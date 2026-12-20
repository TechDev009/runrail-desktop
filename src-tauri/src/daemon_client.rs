//! Unix domain socket client and host bridge for `runraild` (Phases 4-5).
//!
//! Connects to `~/.runrail/runraild.sock` over NDJSON, correlates RPC responses by request id,
//! routes server-pushed `engine:batch` frames to per-engine `BatchSink` channels, and manages
//! optional auto-launch/attach with graceful fallback to the in-process `Supervisor`.

#[cfg(unix)]
use std::collections::{HashMap, HashSet};
#[cfg(unix)]
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::net::Shutdown;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(unix)]
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(unix)]
use std::sync::{mpsc, Arc, Mutex};
#[cfg(unix)]
use std::thread;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use serde::Deserialize;
#[cfg(unix)]
use serde_json::{json, Value};

#[cfg(unix)]
use crate::connections::SYSTEM_ENGINE_ID;
#[cfg(unix)]
use crate::engine::{BatchSink, Behavior, Emitter, EngineInfo, EngineStartInput};
#[cfg(unix)]
use crate::error::{BridgeError, BridgeResult};
#[cfg(unix)]
use crate::workspace::require_id;

#[cfg(unix)]
const MAX_EVENT_LINE_BYTES: usize = 64 * 1024 * 1024;
#[cfg(unix)]
const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(unix)]
const LONG_RPC_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60);
#[cfg(unix)]
const CONNECT_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(unix)]
const SPAWN_READY_TIMEOUT: Duration = Duration::from_secs(5);
#[cfg(unix)]
const SPAWN_POLL_INTERVAL: Duration = Duration::from_millis(50);

#[cfg(unix)]
const LONG_METHODS: &[&str] = &[
    "task.start",
    "task.enqueue",
    "task.steer",
    "turn.enqueue",
    "turn.steer",
    "agent.run",
    "agent.runMany",
    "git.commit",
    "git.push",
    "git.pr.create",
    "check.run",
    "eval.mine",
    "eval.validate",
    "memory.source.sync",
    "session.compact",
    "session.transcript.compact",
    "session.import",
    "backend.switch",
    "provider.discover",
    "model.discover",
    "connector.invoke",
    "plugin.invoke",
    "plugins.invoke",
    "plugin.install",
    "plugins.install",
    "plugin.update",
    "plugins.update",
    "package.install",
    "packages.install",
    "package.update",
    "packages.update",
    "share.create",
];

#[cfg(unix)]
fn is_long_method(method: &str) -> bool {
    LONG_METHODS.contains(&method)
}

#[cfg(unix)]
#[derive(Debug, Deserialize)]
struct IncomingFrame {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    ok: Option<bool>,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<IncomingError>,
    #[serde(default)]
    event: Option<String>,
    #[serde(default, rename = "engineId")]
    engine_id: Option<String>,
}

#[cfg(unix)]
#[derive(Debug, Deserialize)]
struct IncomingError {
    code: String,
    message: String,
}

#[cfg(unix)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonEngineInfo {
    engine_id: String,
    state: String,
    workspace: String,
    backend: String,
    session_id: String,
    #[serde(default)]
    behavior: Behavior,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    connection_id: Option<String>,
    instance: u64,
    #[serde(default)]
    contract: Value,
}

#[cfg(unix)]
impl From<DaemonEngineInfo> for EngineInfo {
    fn from(info: DaemonEngineInfo) -> Self {
        Self {
            engine_id: info.engine_id,
            state: info.state,
            workspace: info.workspace,
            backend: info.backend,
            session_id: info.session_id,
            behavior: info.behavior,
            model: info.model,
            connection_id: info.connection_id,
            instance: info.instance,
            contract: info.contract,
        }
    }
}

#[cfg(unix)]
type PendingMap = Arc<Mutex<HashMap<u64, mpsc::Sender<BridgeResult<Value>>>>>;
#[cfg(unix)]
type SinkMap = Arc<Mutex<HashMap<String, BatchSink>>>;

#[cfg(unix)]
pub struct DaemonClient {
    writer: Mutex<UnixStream>,
    pending: PendingMap,
    sinks: SinkMap,
    next_id: AtomicU64,
    closed: AtomicBool,
}

#[cfg(unix)]
impl Drop for DaemonClient {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
        if let Ok(stream) = self.writer.lock() {
            let _ = stream.shutdown(Shutdown::Both);
        }
        fail_all_pending(&self.pending, &self.sinks);
    }
}

#[cfg(unix)]
impl DaemonClient {
    pub fn default_socket_path() -> BridgeResult<PathBuf> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or_else(|| BridgeError::new("DAEMON_CONFIG_INVALID", "HOME environment variable is not set"))?;
        Ok(home.join(".runrail").join("runraild.sock"))
    }

    pub fn connect(socket_path: &Path, emit: Emitter) -> BridgeResult<Arc<Self>> {
        let stream = UnixStream::connect(socket_path)
            .map_err(|_| BridgeError::new("DAEMON_UNAVAILABLE", "runraild socket is unavailable"))?;
        let _ = stream.set_write_timeout(Some(CONNECT_WRITE_TIMEOUT));
        let reader_stream = stream
            .try_clone()
            .map_err(|_| BridgeError::new("DAEMON_UNAVAILABLE", "could not clone daemon socket"))?;

        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let sinks: SinkMap = Arc::new(Mutex::new(HashMap::new()));
        let client = Arc::new(Self {
            writer: Mutex::new(stream),
            pending: Arc::clone(&pending),
            sinks: Arc::clone(&sinks),
            next_id: AtomicU64::new(1),
            closed: AtomicBool::new(false),
        });

        let weak = Arc::downgrade(&client);
        thread::Builder::new()
            .name("runraild-client-reader".into())
            .spawn(move || {
                let mut reader = BufReader::new(reader_stream);
                let mut line = String::new();
                loop {
                    line.clear();
                    let read = match reader
                        .by_ref()
                        .take((MAX_EVENT_LINE_BYTES + 1) as u64)
                        .read_line(&mut line)
                    {
                        Ok(0) | Err(_) => break,
                        Ok(count) => count,
                    };
                    if read > MAX_EVENT_LINE_BYTES {
                        break;
                    }
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        route_frame(trimmed, &pending, &emit, &sinks);
                    }
                }
                if let Some(client) = weak.upgrade() {
                    client.closed.store(true, Ordering::Release);
                }
                fail_all_pending(&pending, &sinks);
            })
            .map_err(|_| BridgeError::new("DAEMON_UNAVAILABLE", "could not start daemon reader thread"))?;

        Ok(client)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    pub fn request(&self, method: &str, params: Value, timeout: Duration) -> BridgeResult<Value> {
        if self.is_closed() {
            return Err(BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .map_err(|_| BridgeError::new("DAEMON_STATE", "daemon client state is unavailable"))?
            .insert(id, tx);

        let payload = serde_json::to_string(&json!({
            "id": id,
            "method": method,
            "params": params,
        }))
        .map_err(|_| {
            self.remove_pending(id);
            BridgeError::new("CONTROL_INVALID_REQUEST", "daemon request cannot be encoded")
        })?;

        let write_result = {
            let mut writer = match self.writer.lock() {
                Ok(guard) => guard,
                Err(_) => {
                    self.remove_pending(id);
                    return Err(BridgeError::new("DAEMON_STATE", "daemon client state is unavailable"));
                }
            };
            writer
                .write_all(payload.as_bytes())
                .and_then(|()| writer.write_all(b"\n"))
                .and_then(|()| writer.flush())
        };
        if write_result.is_err() {
            self.remove_pending(id);
            self.closed.store(true, Ordering::Release);
            return Err(BridgeError::new("DAEMON_DISCONNECTED", "failed to write to daemon socket"));
        }

        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                self.remove_pending(id);
                Err(BridgeError::new("CONTROL_TIMEOUT", "daemon request timed out"))
            }
        }
    }

    fn remove_pending(&self, id: u64) {
        if let Ok(mut map) = self.pending.lock() {
            map.remove(&id);
        }
    }

    pub fn ping(&self) -> BridgeResult<Value> {
        self.request("daemon.ping", json!({}), Duration::from_secs(2))
    }

    pub fn list_engines(&self) -> BridgeResult<Value> {
        self.request("engine.list", json!({}), DEFAULT_RPC_TIMEOUT)
    }

    pub fn start_engine(&self, params: Value) -> BridgeResult<Value> {
        self.request("engine.start", params, DEFAULT_RPC_TIMEOUT)
    }

    pub fn stop_engine(&self, engine_id: &str) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        if let Ok(mut sinks) = self.sinks.lock() {
            sinks.remove(engine_id);
        }
        self.request("engine.stop", json!({ "engineId": engine_id }), DEFAULT_RPC_TIMEOUT)
    }

    pub fn engine_health(&self, engine_id: &str) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        self.request("engine.health", json!({ "engineId": engine_id }), DEFAULT_RPC_TIMEOUT)
    }

    pub fn engine_rpc(&self, engine_id: &str, method: &str, params: Value) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        let timeout = if is_long_method(method) {
            LONG_RPC_TIMEOUT
        } else {
            DEFAULT_RPC_TIMEOUT
        };
        self.request(
            "engine.rpc",
            json!({
                "engineId": engine_id,
                "method": method,
                "params": params,
            }),
            timeout,
        )
    }

    pub fn stream_start(
        &self,
        engine_id: &str,
        after_seq: i64,
        after_live_seq: Option<u64>,
        sink: BatchSink,
    ) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        if !(-1..=4_000_000).contains(&after_seq) {
            return Err(BridgeError::new("CONTROL_INVALID_INPUT", "event cursor is invalid"));
        }
        let installed = Arc::clone(&sink);
        let previous = self
            .sinks
            .lock()
            .map_err(|_| BridgeError::new("DAEMON_STATE", "daemon stream registry is unavailable"))?
            .insert(engine_id.to_string(), sink);
        let mut params = json!({
            "engineId": engine_id,
            "afterSeq": after_seq,
        });
        if let Some(live) = after_live_seq {
            params["afterLiveSeq"] = json!(live);
        }
        match self.request("engine.stream.start", params, Duration::from_secs(10)) {
            Ok(value) => Ok(value),
            Err(err) => {
                if let Ok(mut sinks) = self.sinks.lock() {
                    if sinks
                        .get(engine_id)
                        .is_some_and(|current| Arc::ptr_eq(current, &installed))
                    {
                        if let Some(prev) = previous {
                            sinks.insert(engine_id.to_string(), prev);
                        } else {
                            sinks.remove(engine_id);
                        }
                    }
                }
                Err(err)
            }
        }
    }

    pub fn stream_stop(&self, engine_id: &str) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        if let Ok(mut sinks) = self.sinks.lock() {
            sinks.remove(engine_id);
        }
        self.request("engine.stream.stop", json!({ "engineId": engine_id }), Duration::from_secs(10))
    }

    pub fn shutdown(&self) -> BridgeResult<Value> {
        self.request("daemon.shutdown", json!({}), Duration::from_secs(5))
    }
}

#[cfg(unix)]
fn fail_all_pending(pending: &PendingMap, sinks: &SinkMap) {
    if let Ok(mut map) = pending.lock() {
        for (_, tx) in map.drain() {
            let _ = tx.send(Err(BridgeError::new("DAEMON_DISCONNECTED", "daemon connection closed")));
        }
    }
    if let Ok(mut map) = sinks.lock() {
        map.clear();
    }
}

#[cfg(unix)]
fn route_frame(line: &str, pending: &PendingMap, emit: &Emitter, sinks: &SinkMap) {
    let Ok(frame) = serde_json::from_str::<IncomingFrame>(line) else {
        return;
    };
    if let Some(ok) = frame.ok {
        let Some(id) = frame.id.as_ref().and_then(Value::as_u64) else {
            return;
        };
        let sender = pending.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&id);
        if let Some(tx) = sender {
            let reply = if ok {
                Ok(frame.result.unwrap_or(Value::Null))
            } else {
                let err = frame.error.unwrap_or(IncomingError {
                    code: "CONTROL_REQUEST_FAILED".into(),
                    message: "daemon request failed".into(),
                });
                Err(BridgeError::new(err.code, err.message))
            };
            let _ = tx.send(reply);
        }
        return;
    }

    let Some(event_name) = frame.event else {
        return;
    };
    if event_name == "engine:batch" {
        let Some(engine_id) = frame.engine_id.as_deref() else {
            return;
        };
        let sink = sinks.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(engine_id).cloned();
        if let Some(sink) = sink {
            sink(line.to_string());
        }
    } else if let Ok(value) = serde_json::from_str::<Value>(line) {
        emit(&event_name, value);
    }
}

/// Returns true when `input` can be handled by `runraild`. Only the system engine (owns OS
/// keychain and private `/secret` + `/login-input` endpoints) and remote SSH threads stay
/// on the in-process `Supervisor`.
#[cfg(unix)]
pub fn daemon_supports_input(input: &EngineStartInput) -> bool {
    input.engine_id != SYSTEM_ENGINE_ID
        && input.session_id != SYSTEM_ENGINE_ID
        && input.remote.is_none()
}

/// Resolves the `runraild` executable path from env override (debug only), bundle resources,
/// or executable sibling.
#[cfg(unix)]
pub fn find_daemon_binary(resource_dir: Option<&Path>) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(value) = std::env::var_os("RUNRAILD_BIN") {
        let path = PathBuf::from(value);
        if path.is_absolute() && path.is_file() {
            return Some(path);
        }
    }
    let mut candidates = Vec::new();
    if let Some(dir) = resource_dir {
        candidates.push(dir.join("runraild"));
        candidates.push(dir.join("bin").join("runraild"));
    }
    if let Some(parent) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) {
        candidates.push(parent.join("runraild"));
    }
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(unix)]
enum DaemonMode {
    Disabled,
    AttachOnly,
    AttachOrSpawn,
}

#[cfg(unix)]
fn daemon_mode() -> DaemonMode {
    match std::env::var("RUNRAIL_USE_DAEMON").ok().as_deref() {
        Some("0" | "false" | "off") => DaemonMode::Disabled,
        Some("1" | "true" | "on") => DaemonMode::AttachOrSpawn,
        _ => DaemonMode::AttachOnly,
    }
}

/// Optional host bridge to `runraild`. Tracks which engine ids live on the daemon so every
/// operation routes to the owning supervisor and falls back cleanly when `runraild` is absent.
#[cfg(unix)]
pub struct DaemonBridge {
    resource_dir: Option<PathBuf>,
    mcp_store_path: Option<PathBuf>,
    emit: Emitter,
    connect_lock: Mutex<()>,
    client: Mutex<Option<Arc<DaemonClient>>>,
    spawned: Mutex<Option<Child>>,
    daemon_engines: Mutex<HashSet<String>>,
}

#[cfg(unix)]
impl DaemonBridge {
    pub fn new(
        resource_dir: Option<PathBuf>,
        mcp_store_path: Option<PathBuf>,
        emit: Emitter,
    ) -> Arc<Self> {
        Arc::new(Self {
            resource_dir,
            mcp_store_path,
            emit,
            connect_lock: Mutex::new(()),
            client: Mutex::new(None),
            spawned: Mutex::new(None),
            daemon_engines: Mutex::new(HashSet::new()),
        })
    }

    pub fn owns_engine(&self, engine_id: &str) -> bool {
        if self.connected_client().is_none() {
            return false;
        }
        self.daemon_engines
            .lock()
            .map(|set| set.contains(engine_id))
            .unwrap_or(false)
    }

    fn clear_client(&self) {
        if let Ok(mut guard) = self.client.lock() {
            *guard = None;
        }
        if let Ok(mut set) = self.daemon_engines.lock() {
            set.clear();
        }
    }

    fn connected_client(&self) -> Option<Arc<DaemonClient>> {
        let mut guard = self.client.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(client) = guard.as_ref() {
            if !client.is_closed() {
                return Some(Arc::clone(client));
            }
            *guard = None;
            drop(guard);
            if let Ok(mut set) = self.daemon_engines.lock() {
                set.clear();
            }
        }
        None
    }

    fn ensure_client(&self) -> Option<Arc<DaemonClient>> {
        let mode = daemon_mode();
        if matches!(mode, DaemonMode::Disabled) {
            return None;
        }
        if let Some(existing) = self.connected_client() {
            return Some(existing);
        }
        // Serialize attach/spawn attempts so concurrent engine starts never spawn two daemons.
        let _guard = self.connect_lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(existing) = self.connected_client() {
            return Some(existing);
        }
        let socket_path = DaemonClient::default_socket_path().ok()?;
        if let Ok(client) = DaemonClient::connect(&socket_path, Arc::clone(&self.emit)) {
            if client.ping().is_ok() {
                if let Ok(mut slot) = self.client.lock() {
                    *slot = Some(Arc::clone(&client));
                }
                return Some(client);
            }
        }
        if !matches!(mode, DaemonMode::AttachOrSpawn) {
            return None;
        }
        let binary = find_daemon_binary(self.resource_dir.as_deref())?;
        let mut command = Command::new(binary);
        if let Some(path) = self.mcp_store_path.as_deref() {
            command.arg("--mcp-store").arg(path);
        }
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        if let Ok(mut spawned) = self.spawned.lock() {
            *spawned = Some(child);
        }
        let deadline = Instant::now() + SPAWN_READY_TIMEOUT;
        while Instant::now() < deadline {
            if let Ok(client) = DaemonClient::connect(&socket_path, Arc::clone(&self.emit)) {
                if client.ping().is_ok() {
                    if let Ok(mut slot) = self.client.lock() {
                        *slot = Some(Arc::clone(&client));
                    }
                    return Some(client);
                }
            }
            thread::sleep(SPAWN_POLL_INTERVAL);
        }
        None
    }

    pub fn try_start_engine(&self, input: &EngineStartInput) -> Option<BridgeResult<EngineInfo>> {
        if !daemon_supports_input(input) {
            return None;
        }
        let client = self.ensure_client()?;
        let params = json!({
            "engineId": input.engine_id,
            "workspace": input.workspace,
            "backend": input.backend,
            "sessionId": input.session_id,
            "behavior": input.behavior,
            "model": input.model,
            "connectionId": input.connection_id,
            "toolConnectionId": input.tool_connection_id,
            "thinking": input.thinking,
            "fastMode": input.fast_mode,
            "continueFrom": input.continue_from,
            "browserTools": input.browser_tools,
            "browserAnySite": input.browser_any_site,
            "threadTools": input.thread_tools,
            "computerTools": input.computer_tools,
            "imageTools": input.image_tools,
            "folders": input.folders,
            "noNifra": input.no_nifra,
        });
        let value = match client.start_engine(params) {
            Ok(value) => value,
            Err(err) if err.code == "DAEMON_DISCONNECTED" => {
                self.clear_client();
                return None;
            }
            Err(err) => return Some(Err(err)),
        };
        let parsed: DaemonEngineInfo = match serde_json::from_value(value) {
            Ok(info) => info,
            Err(_) => {
                return Some(Err(BridgeError::new(
                    "CONTROL_INVALID_RESPONSE",
                    "daemon returned invalid engine info",
                )))
            }
        };
        if let Ok(mut set) = self.daemon_engines.lock() {
            set.insert(parsed.engine_id.clone());
        }
        Some(Ok(parsed.into()))
    }

    pub fn stop_engine(&self, engine_id: &str) -> BridgeResult<()> {
        if let Ok(mut set) = self.daemon_engines.lock() {
            set.remove(engine_id);
        }
        let client = self
            .connected_client()
            .ok_or_else(|| BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"))?;
        client.stop_engine(engine_id).map(|_| ())
    }

    pub fn engine_health(&self, engine_id: &str) -> BridgeResult<Value> {
        let client = self
            .connected_client()
            .ok_or_else(|| BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"))?;
        client.engine_health(engine_id)
    }

    pub fn engine_rpc(&self, engine_id: &str, method: &str, params: Value) -> BridgeResult<Value> {
        let client = self
            .connected_client()
            .ok_or_else(|| BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"))?;
        client.engine_rpc(engine_id, method, params)
    }

    pub fn stream_start(
        &self,
        engine_id: &str,
        after_seq: i64,
        after_live_seq: Option<u64>,
        sink: BatchSink,
    ) -> BridgeResult<()> {
        let client = self
            .connected_client()
            .ok_or_else(|| BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"))?;
        client.stream_start(engine_id, after_seq, after_live_seq, sink).map(|_| ())
    }

    pub fn stream_stop(&self, engine_id: &str) -> BridgeResult<()> {
        let client = self
            .connected_client()
            .ok_or_else(|| BridgeError::new("DAEMON_DISCONNECTED", "daemon connection is closed"))?;
        client.stream_stop(engine_id).map(|_| ())
    }

    pub fn merge_list(&self, mut local: Vec<EngineInfo>) -> Vec<EngineInfo> {
        let Some(client) = self.connected_client() else {
            return local;
        };
        let Ok(value) = client.list_engines() else {
            return local;
        };
        let Some(engines) = value.get("engines").and_then(Value::as_array) else {
            return local;
        };
        let mut seen: HashSet<String> = local.iter().map(|info| info.engine_id.clone()).collect();
        for item in engines {
            if let Ok(info) = serde_json::from_value::<DaemonEngineInfo>(item.clone()) {
                if seen.insert(info.engine_id.clone()) {
                    local.push(info.into());
                }
            }
        }
        local
    }

    pub fn shutdown_if_spawned(&self) {
        let spawned = self.spawned.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take();
        if spawned.is_none() {
            return;
        }
        if let Some(client) = self.connected_client() {
            let _ = client.shutdown();
        }
        self.clear_client();
        if let Some(mut child) = spawned {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if !matches!(child.try_wait(), Ok(None)) {
                    return;
                }
                thread::sleep(Duration::from_millis(40));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(not(unix))]
pub struct DaemonBridge;

#[cfg(not(unix))]
impl DaemonBridge {
    pub fn new(
        _resource_dir: Option<std::path::PathBuf>,
        _mcp_store_path: Option<std::path::PathBuf>,
        _emit: crate::engine::Emitter,
    ) -> std::sync::Arc<Self> {
        std::sync::Arc::new(Self)
    }

    pub fn owns_engine(&self, _engine_id: &str) -> bool {
        false
    }

    pub fn try_start_engine(
        &self,
        _input: &crate::engine::EngineStartInput,
    ) -> Option<crate::error::BridgeResult<crate::engine::EngineInfo>> {
        None
    }

    pub fn stop_engine(&self, _engine_id: &str) -> crate::error::BridgeResult<()> {
        Err(crate::error::BridgeError::new("DAEMON_UNAVAILABLE", "runraild requires Unix"))
    }

    pub fn engine_health(&self, _engine_id: &str) -> crate::error::BridgeResult<serde_json::Value> {
        Err(crate::error::BridgeError::new("DAEMON_UNAVAILABLE", "runraild requires Unix"))
    }

    pub fn engine_rpc(
        &self,
        _engine_id: &str,
        _method: &str,
        _params: serde_json::Value,
    ) -> crate::error::BridgeResult<serde_json::Value> {
        Err(crate::error::BridgeError::new("DAEMON_UNAVAILABLE", "runraild requires Unix"))
    }

    pub fn stream_start(
        &self,
        _engine_id: &str,
        _after_seq: i64,
        _after_live_seq: Option<u64>,
        _sink: crate::engine::BatchSink,
    ) -> crate::error::BridgeResult<()> {
        Err(crate::error::BridgeError::new("DAEMON_UNAVAILABLE", "runraild requires Unix"))
    }

    pub fn stream_stop(&self, _engine_id: &str) -> crate::error::BridgeResult<()> {
        Err(crate::error::BridgeError::new("DAEMON_UNAVAILABLE", "runraild requires Unix"))
    }

    pub fn merge_list(&self, local: Vec<crate::engine::EngineInfo>) -> Vec<crate::engine::EngineInfo> {
        local
    }

    pub fn shutdown_if_spawned(&self) {}
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn routes_rpc_responses_and_per_engine_stream_events() {
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx_ok, rx_ok) = mpsc::channel();
        let (tx_err, rx_err) = mpsc::channel();
        pending.lock().unwrap().insert(1, tx_ok);
        pending.lock().unwrap().insert(2, tx_err);

        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let events_seen = Arc::clone(&events);
        let emit: Emitter = Arc::new(move |name, payload| {
            events_seen.lock().unwrap().push((name.to_string(), payload));
        });

        let batches_a: Arc<Mutex<Vec<String>>> = Arc::default();
        let seen_a = Arc::clone(&batches_a);
        let batches_b: Arc<Mutex<Vec<String>>> = Arc::default();
        let seen_b = Arc::clone(&batches_b);
        let sinks: SinkMap = Arc::new(Mutex::new(HashMap::new()));
        sinks.lock().unwrap().insert(
            "t1".into(),
            Arc::new(move |payload| seen_a.lock().unwrap().push(payload)),
        );
        sinks.lock().unwrap().insert(
            "t2".into(),
            Arc::new(move |payload| seen_b.lock().unwrap().push(payload)),
        );

        route_frame(r#"{"id":1,"ok":true,"result":{"protocol":1}}"#, &pending, &emit, &sinks);
        assert_eq!(rx_ok.recv().unwrap().unwrap(), json!({ "protocol": 1 }));

        route_frame(
            r#"{"id":2,"ok":false,"error":{"code":"ENGINE_NOT_RUNNING","message":"engine is not running"}}"#,
            &pending,
            &emit,
            &sinks,
        );
        assert_eq!(rx_err.recv().unwrap().unwrap_err().code, "ENGINE_NOT_RUNNING");

        let batch_t1 = r#"{"event":"engine:batch","engineId":"t1","frames":[{"kind":"event","data":{"seq":1}}]}"#;
        let batch_t2 = r#"{"event":"engine:batch","engineId":"t2","frames":[{"kind":"live","data":{"liveSeq":4}}]}"#;
        let batch_other = r#"{"event":"engine:batch","engineId":"unknown","frames":[]}"#;
        route_frame(batch_t1, &pending, &emit, &sinks);
        route_frame(batch_t2, &pending, &emit, &sinks);
        route_frame(batch_other, &pending, &emit, &sinks);
        assert_eq!(batches_a.lock().unwrap().as_slice(), [batch_t1]);
        assert_eq!(batches_b.lock().unwrap().as_slice(), [batch_t2]);

        route_frame(
            r#"{"event":"control:stream","engineId":"t1","state":"reconnecting","code":"CONTROL_STREAM_CLOSED"}"#,
            &pending,
            &emit,
            &sinks,
        );
        let captured = events.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0].0, "control:stream");
        assert_eq!(captured[0].1["state"], "reconnecting");

        route_frame("not-json", &pending, &emit, &sinks);
        assert_eq!(captured.len(), 1);
    }

    #[test]
    fn fail_all_pending_clears_waiters_and_sinks() {
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let sinks: SinkMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = mpsc::channel();
        pending.lock().unwrap().insert(42, tx);
        sinks.lock().unwrap().insert("t1".into(), Arc::new(|_| {}));
        fail_all_pending(&pending, &sinks);
        assert!(pending.lock().unwrap().is_empty());
        assert!(sinks.lock().unwrap().is_empty());
        assert_eq!(rx.recv().unwrap().unwrap_err().code, "DAEMON_DISCONNECTED");
    }

    #[test]
    fn daemon_input_filter_and_info_conversion() {
        let base = EngineStartInput {
            engine_id: "t1".into(),
            workspace: "/tmp".into(),
            backend: "native".into(),
            session_id: "s1".into(),
            behavior: None,
            model: Some("gpt-5.5".into()),
            connection_id: None,
            tool_connection_id: None,
            thinking: None,
            fast_mode: false,
            continue_from: None,
            browser_tools: false,
            browser_any_site: false,
            thread_tools: false,
            computer_tools: false,
            image_tools: false,
            folders: Vec::new(),
            remote: None,
            no_nifra: false,
        };
        assert!(daemon_supports_input(&base));
        assert!(!daemon_supports_input(&EngineStartInput {
            engine_id: SYSTEM_ENGINE_ID.into(),
            ..base.clone()
        }));
        assert!(daemon_supports_input(&EngineStartInput {
            connection_id: Some("acct-1".into()),
            ..base.clone()
        }));
        assert!(daemon_supports_input(&EngineStartInput {
            browser_tools: true,
            ..base.clone()
        }));
        assert!(daemon_supports_input(&EngineStartInput {
            behavior: Some(Behavior::default()),
            ..base.clone()
        }));
        assert!(!daemon_supports_input(&EngineStartInput {
            remote: Some("rm-1".into()),
            ..base
        }));

        let raw = json!({
            "engineId": "t1",
            "state": "running",
            "workspace": "/tmp",
            "backend": "native",
            "sessionId": "s1",
            "model": "gpt-5.5",
            "instance": 3,
            "contract": {}
        });
        let info: EngineInfo = serde_json::from_value::<DaemonEngineInfo>(raw).unwrap().into();
        assert_eq!(info.engine_id, "t1");
        assert_eq!(info.instance, 3);
        assert_eq!(info.behavior, Behavior::default());
        assert!(info.connection_id.is_none());
    }

    #[test]
    fn finds_daemon_binary_in_resource_dir() {
        let dir = std::env::temp_dir().join(format!("runraild-find-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let bin = dir.join("bin/runraild");
        std::fs::write(&bin, b"").unwrap();
        assert_eq!(find_daemon_binary(Some(&dir)), Some(bin));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_long_rpc_methods() {
        assert!(is_long_method("turn.enqueue"));
        assert!(is_long_method("task.start"));
        assert!(is_long_method("git.commit"));
        assert!(!is_long_method("control.describe"));
        assert!(!is_long_method("turn.cancel"));
    }
}
