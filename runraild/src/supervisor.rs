//! Headless supervisor for `runrail control` worker processes (one engine per thread).
//!
//! Owns process spawning, health/RPC forwarding, idle monitoring, and graceful shutdown.
//! Configuration validation lives in `config.rs`; SSE streaming lives in `stream.rs`.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::config::{load_mcp_section, require_id, valid_method, valid_token, write_config_atomic};
pub use crate::config::{Behavior, EngineStartInput};
use crate::error::{BridgeError, BridgeResult};
use crate::http;
use crate::stream::{run_stream, Cursor};
pub use crate::stream::{EventSink, StreamStop};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(90);
const RPC_TIMEOUT: Duration = Duration::from_secs(120);
const LONG_RPC_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60);
const MAX_RPC_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_REQUEST_BYTES: usize = 1024 * 1024;
const MONITOR_INTERVAL: Duration = Duration::from_millis(500);
#[cfg(unix)]
const STOP_GRACE: Duration = Duration::from_secs(3);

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

const START_REFUSALS: [&str; 3] = [
    "CONNECTION_NOT_FOUND",
    "CONNECTION_INVALID",
    "ENDPOINT_DENIED",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EngineInfoRef<'a> {
    engine_id: &'a str,
    state: &'static str,
    workspace: &'a str,
    backend: &'a str,
    session_id: &'a str,
    behavior: &'a Behavior,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connection_id: Option<&'a str>,
    instance: u64,
    contract: &'a Value,
}

#[derive(Debug, Deserialize)]
struct ReadyHandshake {
    #[serde(rename = "type")]
    kind: String,
    url: String,
    token: String,
    #[serde(flatten)]
    contract: Map<String, Value>,
}

static NEXT_INSTANCE: AtomicU64 = AtomicU64::new(1);

pub(crate) struct Engine {
    pub(crate) input: EngineStartInput,
    instance: u64,
    child: Mutex<Child>,
    pub(crate) address: SocketAddr,
    pub(crate) token: String,
    contract: Value,
    stream_stop: Mutex<Option<Arc<StreamStop>>>,
    pub(crate) exited: AtomicBool,
}

impl Engine {
    fn info_value(&self) -> BridgeResult<Value> {
        let default_behavior;
        let behavior = match self.input.behavior.as_ref() {
            Some(behavior) => behavior,
            None => {
                default_behavior = Behavior::default();
                &default_behavior
            }
        };
        serde_json::to_value(EngineInfoRef {
            engine_id: &self.input.engine_id,
            state: if self.exited.load(Ordering::Acquire) {
                "exited"
            } else {
                "running"
            },
            workspace: &self.input.workspace,
            backend: &self.input.backend,
            session_id: &self.input.session_id,
            behavior,
            model: self.input.model.as_deref(),
            connection_id: self.input.connection_id.as_deref(),
            instance: self.instance,
            contract: &self.contract,
        })
        .map_err(|_| BridgeError::new("INTERNAL_ERROR", "failed to encode engine info"))
    }

    fn stop_stream(&self) {
        if let Ok(mut guard) = self.stream_stop.lock() {
            if let Some(stop) = guard.take() {
                stop.stop();
            }
        }
    }

    fn terminate(&self) {
        self.exited.store(true, Ordering::Release);
        self.stop_stream();
        if let Ok(mut child) = self.child.lock() {
            terminate_child(&mut child);
        }
    }
}

#[allow(unsafe_code)]
fn terminate_child(child: &mut Child) {
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    #[cfg(unix)]
    {
        if let Ok(pid) = i32::try_from(child.id()) {
            // SAFETY: kill(2) targets our own un-reaped child process.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
            let deadline = Instant::now() + STOP_GRACE;
            while Instant::now() < deadline {
                if !matches!(child.try_wait(), Ok(None)) {
                    return;
                }
                thread::sleep(Duration::from_millis(40));
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn state_error() -> BridgeError {
    BridgeError::new("CONTROL_STATE", "engine state is unavailable")
}

pub struct EngineSupervisor {
    engines: Mutex<HashMap<String, Arc<Engine>>>,
    start_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    data_dir: PathBuf,
    mcp_store_path: PathBuf,
    monitor_started: AtomicBool,
}

impl EngineSupervisor {
    #[cfg(test)]
    pub fn new(data_dir: PathBuf) -> Arc<Self> {
        let mcp_store_path = data_dir.join("mcp-servers.json");
        Self::with_mcp_store(data_dir, mcp_store_path)
    }

    pub fn with_mcp_store(data_dir: PathBuf, mcp_store_path: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            engines: Mutex::new(HashMap::new()),
            start_locks: Mutex::new(HashMap::new()),
            data_dir,
            mcp_store_path,
            monitor_started: AtomicBool::new(false),
        })
    }

    pub fn count(&self) -> usize {
        self.engines.lock().map(|guard| guard.len()).unwrap_or(0)
    }

    pub fn list(&self) -> BridgeResult<Vec<Value>> {
        let engines = self.engines.lock().map_err(|_| state_error())?;
        engines.values().map(|engine| engine.info_value()).collect()
    }

    fn engine(&self, engine_id: &str) -> BridgeResult<Arc<Engine>> {
        let engines = self.engines.lock().map_err(|_| state_error())?;
        let engine = engines
            .get(engine_id)
            .map(Arc::clone)
            .ok_or_else(|| BridgeError::new("ENGINE_NOT_RUNNING", "engine is not running"))?;
        if engine.exited.load(Ordering::Acquire) {
            return Err(BridgeError::new(
                "ENGINE_NOT_RUNNING",
                "engine is not running",
            ));
        }
        Ok(engine)
    }

    pub fn start(self: &Arc<Self>, input: EngineStartInput) -> BridgeResult<Value> {
        let input = input.normalized()?;
        let engine_id = input.engine_id.clone();
        let lock = {
            let mut locks = self.start_locks.lock().map_err(|_| state_error())?;
            if let Some(existing) = locks.get(&engine_id) {
                Arc::clone(existing)
            } else {
                let created = Arc::new(Mutex::new(()));
                locks.insert(engine_id.clone(), Arc::clone(&created));
                created
            }
        };
        let started = match lock.lock() {
            Ok(_guard) => self.start_locked(input),
            Err(_) => Err(state_error()),
        };
        if let Ok(mut locks) = self.start_locks.lock() {
            if locks
                .get(&engine_id)
                .is_some_and(|held| Arc::ptr_eq(held, &lock) && Arc::strong_count(held) == 2)
            {
                locks.remove(&engine_id);
            }
        }
        started
    }

    fn start_locked(self: &Arc<Self>, input: EngineStartInput) -> BridgeResult<Value> {
        let replaced: Vec<Arc<Engine>> = {
            let mut engines = self.engines.lock().map_err(|_| state_error())?;
            if let Some(existing) = engines.get(&input.engine_id) {
                if !existing.exited.load(Ordering::Acquire) && existing.input == input {
                    return existing.info_value();
                }
            }
            let ids: Vec<String> = engines
                .iter()
                .filter(|(id, engine)| {
                    **id == input.engine_id || engine.input.session_id == input.session_id
                })
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| engines.remove(id)).collect()
        };
        for engine in replaced {
            engine.terminate();
        }

        let session_dir = self.data_dir.join("threads").join(&input.session_id);
        std::fs::create_dir_all(&session_dir).map_err(|_| {
            BridgeError::new("SESSION_STORAGE_INVALID", "thread storage is unavailable")
        })?;
        let config_path = session_dir.join("config.json");
        let default_behavior;
        let behavior = match input.behavior.as_ref() {
            Some(behavior) => behavior,
            None => {
                default_behavior = Behavior::default();
                &default_behavior
            }
        };
        let mut contents = behavior.file_contents();
        if let Some(mcp) = load_mcp_section(&self.mcp_store_path, &input.workspace) {
            contents["mcp"] = mcp;
        }
        let config = serde_json::to_vec_pretty(&contents).map_err(|_| {
            BridgeError::new("CONTROL_INVALID_INPUT", "behavior settings are invalid")
        })?;
        write_config_atomic(&config_path, &config)?;
        let mut command = self.launch_command(&input, &session_dir, &config_path)?;
        let engine = Arc::new(spawn_engine(&mut command, input)?);
        let info = engine.info_value()?;
        let key = engine.input.engine_id.clone();
        self.engines
            .lock()
            .map_err(|_| state_error())?
            .insert(key, engine);
        self.ensure_monitor();
        Ok(info)
    }

    pub fn stop(&self, engine_id: &str) -> BridgeResult<()> {
        require_id(engine_id, "engine id")?;
        let engine = self
            .engines
            .lock()
            .map_err(|_| state_error())?
            .remove(engine_id);
        if let Some(engine) = engine {
            engine.terminate();
        }
        Ok(())
    }

    pub fn stop_all(&self) {
        let engines: Vec<Arc<Engine>> = match self.engines.lock() {
            Ok(mut engines) => engines.drain().map(|(_, engine)| engine).collect(),
            Err(_) => return,
        };
        let handles: Vec<_> = engines
            .into_iter()
            .map(|engine| thread::spawn(move || engine.terminate()))
            .collect();
        for handle in handles {
            let _ = handle.join();
        }
    }

    pub fn health(&self, engine_id: &str) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        let engine = self.engine(engine_id)?;
        let (status, bytes) = http::request(
            engine.address,
            &engine.token,
            "GET",
            "/health",
            None,
            RPC_TIMEOUT,
            MAX_RPC_RESPONSE_BYTES,
        )?;
        if !(200..300).contains(&status) {
            return Err(
                BridgeError::new("CONTROL_UNAVAILABLE", "control engine is unhealthy")
                    .with_status(status),
            );
        }
        serde_json::from_slice(&bytes).map_err(|_| {
            BridgeError::new(
                "CONTROL_INVALID_RESPONSE",
                "control response JSON is invalid",
            )
        })
    }

    pub fn rpc(&self, engine_id: &str, method: &str, params: Value) -> BridgeResult<Value> {
        require_id(engine_id, "engine id")?;
        if !valid_method(method) {
            return Err(BridgeError::new(
                "CONTROL_INVALID_METHOD",
                "control method is invalid",
            ));
        }
        if !params.is_object() {
            return Err(BridgeError::new(
                "CONTROL_INVALID_REQUEST",
                "control params must be an object",
            ));
        }
        let body = serde_json::to_vec(&json!({
            "protocol": 1,
            "method": method,
            "params": params,
        }))
        .map_err(|_| {
            BridgeError::new(
                "CONTROL_INVALID_REQUEST",
                "control request cannot be encoded",
            )
        })?;
        if body.len() > MAX_REQUEST_BYTES {
            return Err(BridgeError::new(
                "CONTROL_BODY_LIMIT",
                "control request is too large",
            ));
        }
        let engine = self.engine(engine_id)?;
        let timeout = if LONG_METHODS.contains(&method) {
            LONG_RPC_TIMEOUT
        } else {
            RPC_TIMEOUT
        };
        let (status, bytes) = http::request(
            engine.address,
            &engine.token,
            "POST",
            "/rpc",
            Some(&body),
            timeout,
            MAX_RPC_RESPONSE_BYTES,
        )?;
        parse_rpc_response(status, &bytes)
    }

    pub fn stream_start(
        self: &Arc<Self>,
        engine_id: &str,
        after_seq: i64,
        after_live_seq: Option<u64>,
        sink: EventSink,
    ) -> BridgeResult<Arc<StreamStop>> {
        require_id(engine_id, "engine id")?;
        if !(-1..=4_000_000).contains(&after_seq) {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "event cursor is invalid",
            ));
        }
        let engine = self.engine(engine_id)?;
        let stop = Arc::new(StreamStop::default());
        {
            let mut guard = engine.stream_stop.lock().map_err(|_| state_error())?;
            if let Some(previous) = guard.replace(Arc::clone(&stop)) {
                previous.stop();
            }
        }
        let handle = Arc::clone(&stop);
        let cursor = Cursor {
            seq: after_seq,
            live: after_live_seq,
        };
        thread::Builder::new()
            .name(format!("runraild-stream-{engine_id}"))
            .spawn(move || run_stream(engine, cursor, stop, sink))
            .map_err(|_| {
                BridgeError::new("CONTROL_STREAM_FAILED", "event stream could not start")
            })?;
        Ok(handle)
    }

    pub fn stream_stop(&self, engine_id: &str) -> BridgeResult<()> {
        require_id(engine_id, "engine id")?;
        if let Some(engine) = self
            .engines
            .lock()
            .map_err(|_| state_error())?
            .get(engine_id)
        {
            engine.stop_stream();
        }
        Ok(())
    }

    pub fn stream_stop_if(&self, engine_id: &str, handle: &Arc<StreamStop>) {
        let engine = self
            .engines
            .lock()
            .ok()
            .and_then(|map| map.get(engine_id).map(Arc::clone));
        if let Some(engine) = engine {
            if let Ok(mut guard) = engine.stream_stop.lock() {
                if guard
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, handle))
                {
                    if let Some(stop) = guard.take() {
                        stop.stop();
                    }
                }
            }
        }
    }

    fn launch_command(
        &self,
        input: &EngineStartInput,
        session_dir: &Path,
        config_path: &Path,
    ) -> BridgeResult<Command> {
        let workspace = Path::new(&input.workspace);
        let (mut command, cwd) = resolve_program(workspace)?;
        command
            .arg("control")
            .arg("--backend")
            .arg(&input.backend)
            .arg("--cwd")
            .arg(&input.workspace)
            .arg("--session-dir")
            .arg(session_dir)
            .arg("--session-id")
            .arg(&input.session_id)
            .arg("--config")
            .arg(config_path)
            .arg("--transcript-dir")
            .arg(session_dir.join("transcript"))
            .arg("--worktree-root")
            .arg(self.data_dir.join("worktrees"))
            .arg("--checkpoints")
            .arg("--port")
            .arg("0")
            .arg("--json")
            .arg("--exit-on-stdin-close");

        if cfg!(unix) {
            command.arg("--terminal");
            if let Some(shell) = input
                .behavior
                .as_ref()
                .and_then(|behavior| behavior.shell.as_deref())
            {
                command.arg("--terminal-shell").arg(shell);
            }
        }
        if input.browser_tools {
            command.arg("--browser-tools");
            if input.browser_any_site {
                command.arg("--browser-any-site");
            }
        }
        if input.thread_tools {
            command.arg("--thread-tools");
        }
        if input.computer_tools {
            command.arg("--computer-tools");
        }
        if input.image_tools {
            command.arg("--image-tools");
        }
        for folder in &input.folders {
            command.arg("--add-dir").arg(folder);
        }
        if input.no_nifra {
            command.arg("--no-nifra");
        }
        if let Some(model) = &input.model {
            command.arg("--model").arg(model);
        }
        if let Some(connection) = &input.connection_id {
            command.arg("--connection").arg(connection);
        }
        if let Some(tool_connection) = &input.tool_connection_id {
            command.arg("--tool-connection").arg(tool_connection);
        }
        if let Some(thinking) = &input.thinking {
            command.arg("--thinking").arg(thinking);
        }
        if matches!(input.backend.as_str(), "codex" | "claude-code") {
            command
                .arg("--harness-fast-mode")
                .arg(if input.fast_mode { "on" } else { "off" });
        }
        if let Some(parent) = &input.continue_from {
            require_id(parent, "thread to continue")?;
            command
                .arg("--continue-from-dir")
                .arg(
                    self.data_dir
                        .join("threads")
                        .join(parent)
                        .join("transcript"),
                )
                .arg("--continue-from-session")
                .arg(parent);
        }
        command.current_dir(cwd).env("RUNRAIL_DESKTOP", "1");
        Ok(command)
    }

    fn ensure_monitor(self: &Arc<Self>) {
        if self.monitor_started.swap(true, Ordering::AcqRel) {
            return;
        }
        let weak = Arc::downgrade(self);
        let _ = thread::Builder::new()
            .name("runraild-monitor".into())
            .spawn(move || loop {
                let Some(supervisor) = weak.upgrade() else {
                    break;
                };
                let engines: Vec<(String, Arc<Engine>)> = {
                    let Ok(guard) = supervisor.engines.lock() else {
                        break;
                    };
                    if guard.is_empty() {
                        supervisor.monitor_started.store(false, Ordering::Release);
                        return;
                    }
                    guard
                        .iter()
                        .map(|(id, engine)| (id.clone(), Arc::clone(engine)))
                        .collect()
                };
                for (id, engine) in engines {
                    if engine.exited.load(Ordering::Acquire) {
                        continue;
                    }
                    let exited = match engine.child.try_lock() {
                        Ok(mut child) => matches!(child.try_wait(), Ok(Some(_)) | Err(_)),
                        Err(_) => false,
                    };
                    if !exited {
                        continue;
                    }
                    engine.exited.store(true, Ordering::Release);
                    engine.stop_stream();
                    if let Ok(mut engines) = supervisor.engines.lock() {
                        if engines
                            .get(&id)
                            .is_some_and(|current| Arc::ptr_eq(current, &engine))
                        {
                            engines.remove(&id);
                        }
                    }
                }
                drop(supervisor);
                thread::sleep(MONITOR_INTERVAL);
            });
    }
}

impl Drop for EngineSupervisor {
    fn drop(&mut self) {
        self.stop_all();
    }
}

fn spawn_engine(command: &mut Command, input: EngineStartInput) -> BridgeResult<Engine> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => BridgeError::new(
                "CONTROL_EXECUTABLE_MISSING",
                "Runrail is not installed or not on PATH",
            ),
            _ => BridgeError::new("CONTROL_START_FAILED", "could not start the Runrail engine"),
        })?;
    let stdout = child.stdout.take();
    let stderr_tail = Arc::new(Mutex::new(Vec::<u8>::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&stderr_tail);
        thread::spawn(move || drain_tail(stderr, &tail));
    }
    let Some(stdout) = stdout else {
        terminate_child(&mut child);
        return Err(BridgeError::new(
            "CONTROL_START_FAILED",
            "engine output is unavailable",
        ));
    };
    let (sender, receiver) = mpsc::channel::<Option<String>>();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let result = match reader.by_ref().take(256 * 1024).read_line(&mut line) {
            Ok(count) if count > 0 => Some(line),
            _ => None,
        };
        let _ = sender.send(result);
        let mut sink = [0_u8; 8192];
        while matches!(reader.read(&mut sink), Ok(count) if count > 0) {}
    });
    let fail = |child: &mut Child, code: &str, message: &str| {
        terminate_child(child);
        let detail = stderr_tail
            .lock()
            .ok()
            .and_then(|tail| error_code_in(&tail));
        let mut error = BridgeError::new(start_error_code(code, detail.as_deref()), message);
        if let Some(detail) = detail {
            error.message = format!("{message} ({detail})");
        }
        error
    };
    let line = match receiver.recv_timeout(HANDSHAKE_TIMEOUT) {
        Ok(Some(line)) => line,
        Ok(None) => {
            thread::sleep(Duration::from_millis(100));
            return Err(fail(
                &mut child,
                "CONTROL_START_FAILED",
                "engine exited before it was ready",
            ));
        }
        Err(_) => {
            return Err(fail(
                &mut child,
                "CONTROL_START_TIMEOUT",
                "engine did not become ready in time",
            ))
        }
    };
    let ready: ReadyHandshake = match serde_json::from_str(line.trim()) {
        Ok(ready) => ready,
        Err(_) => {
            return Err(fail(
                &mut child,
                "CONTROL_HANDSHAKE_INVALID",
                "engine handshake is invalid",
            ))
        }
    };
    if ready.kind != "control.ready" || !valid_token(&ready.token) {
        return Err(fail(
            &mut child,
            "CONTROL_HANDSHAKE_INVALID",
            "engine handshake is invalid",
        ));
    }
    let address = match http::loopback_address(&ready.url) {
        Ok(address) => address,
        Err(error) => {
            terminate_child(&mut child);
            return Err(error);
        }
    };
    Ok(Engine {
        instance: NEXT_INSTANCE.fetch_add(1, Ordering::Relaxed),
        input,
        child: Mutex::new(child),
        address,
        token: ready.token,
        contract: Value::Object(ready.contract),
        stream_stop: Mutex::new(None),
        exited: AtomicBool::new(false),
    })
}

fn resolve_program(workspace: &Path) -> BridgeResult<(Command, PathBuf)> {
    #[cfg(debug_assertions)]
    if let Some(value) = std::env::var_os("RUNRAIL_CONTROL_BIN") {
        let path = PathBuf::from(value);
        if !path.is_absolute() || !path.is_file() {
            return Err(BridgeError::new(
                "CONTROL_EXECUTABLE_INVALID",
                "configured Runrail executable is invalid",
            ));
        }
        return Ok((Command::new(path), workspace.to_path_buf()));
    }
    if let Some(parent) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
    {
        let sibling = parent.join("runrail");
        if sibling.is_file() {
            return Ok((Command::new(sibling), workspace.to_path_buf()));
        }
    }
    #[cfg(debug_assertions)]
    {
        let core_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../runrail");
        let cli = core_root.join("src/cli.ts");
        if let Some(bun) = find_on_path("bun").filter(|_| cli.is_file()) {
            let mut command = Command::new(bun);
            command.arg("run").arg(cli);
            return Ok((command, core_root));
        }
    }
    let program = find_on_path("runrail").unwrap_or_else(|| PathBuf::from("runrail"));
    Ok((Command::new(program), workspace.to_path_buf()))
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn drain_tail(mut stderr: impl Read, tail: &Mutex<Vec<u8>>) {
    let mut buffer = [0_u8; 4096];
    while let Ok(count) = stderr.read(&mut buffer) {
        if count == 0 {
            break;
        }
        if let Ok(mut tail) = tail.lock() {
            tail.extend_from_slice(&buffer[..count]);
            let excess = tail.len().saturating_sub(4096);
            tail.drain(..excess);
        }
    }
}

fn start_error_code<'a>(code: &'a str, detail: Option<&'a str>) -> &'a str {
    detail
        .filter(|detail| START_REFUSALS.contains(detail))
        .unwrap_or(code)
}

pub fn error_code_in(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    text.split(|char: char| !(char.is_ascii_uppercase() || char.is_ascii_digit() || char == '_'))
        .rfind(|token| {
            token.len() >= 6
                && token.len() <= 64
                && token.contains('_')
                && token.starts_with(|c: char| c.is_ascii_uppercase())
        })
        .map(str::to_string)
}

fn bounded_code(value: Option<&str>) -> String {
    value
        .filter(|code| {
            !code.is_empty()
                && code.len() <= 64
                && code
                    .bytes()
                    .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        })
        .unwrap_or("CONTROL_REQUEST_FAILED")
        .to_string()
}

fn bounded_message(value: Option<&str>) -> String {
    let message = value.unwrap_or("control request failed");
    message
        .chars()
        .filter(|char| !char.is_control())
        .take(512)
        .collect()
}

pub fn parse_rpc_response(status: u16, bytes: &[u8]) -> BridgeResult<Value> {
    let mut value: Value = serde_json::from_slice(bytes).map_err(|_| {
        BridgeError::new(
            "CONTROL_INVALID_RESPONSE",
            "control response JSON is invalid",
        )
        .with_status(status)
    })?;
    if (200..300).contains(&status) && value.get("ok").and_then(Value::as_bool) == Some(true) {
        return value
            .as_object_mut()
            .and_then(|object| object.remove("result"))
            .ok_or_else(|| {
                BridgeError::new(
                    "CONTROL_INVALID_RESPONSE",
                    "control response result is missing",
                )
            });
    }
    let error = value.get("error");
    let (code, message) = match error {
        Some(Value::String(code)) => (Some(code.as_str()), None),
        Some(Value::Object(object)) => (
            object.get("code").and_then(Value::as_str),
            object.get("message").and_then(Value::as_str),
        ),
        _ => (None, None),
    };
    Err(BridgeError::new(bounded_code(code), bounded_message(message)).with_status(status))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_errors_are_bounded_and_content_free() {
        let ok = parse_rpc_response(200, br#"{"ok":true,"result":{"a":1}}"#).unwrap();
        assert_eq!(ok, json!({ "a": 1 }));
        let err = parse_rpc_response(
            409,
            br#"{"ok":false,"error":{"code":"CONTROL_TASK_BUSY","message":"task is busy"}}"#,
        )
        .unwrap_err();
        assert_eq!(err.code, "CONTROL_TASK_BUSY");
        assert_eq!(err.status, Some(409));
        let bad =
            parse_rpc_response(500, br#"{"ok":false,"error":{"code":"bad code"}}"#).unwrap_err();
        assert_eq!(bad.code, "CONTROL_REQUEST_FAILED");
    }

    #[test]
    fn stderr_code_extraction_skips_free_text() {
        assert_eq!(
            error_code_in(b"error: BEHAVIOR_CONFIG_INVALID\n"),
            Some("BEHAVIOR_CONFIG_INVALID".into())
        );
        assert_eq!(error_code_in(b"plain failure with sk-secret-123"), None);
    }

    #[test]
    fn idle_monitor_exits_cleanly() {
        let dir = std::env::temp_dir().join(format!("runraild-mon-{}", std::process::id()));
        let supervisor = EngineSupervisor::new(dir);
        supervisor.ensure_monitor();
        let deadline = Instant::now() + Duration::from_secs(2);
        while supervisor.monitor_started.load(Ordering::Acquire) {
            assert!(Instant::now() < deadline, "idle monitor did not exit");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn validates_stream_cursors_and_engine_ids() {
        let dir = std::env::temp_dir().join(format!("runraild-stream-val-{}", std::process::id()));
        let supervisor = EngineSupervisor::new(dir);
        let sink: EventSink = Arc::new(|_| true);
        assert_eq!(
            supervisor
                .stream_start("../bad", -1, None, Arc::clone(&sink))
                .unwrap_err()
                .code,
            "CONTROL_INVALID_INPUT"
        );
        assert_eq!(
            supervisor
                .stream_start("t1", -2, None, Arc::clone(&sink))
                .unwrap_err()
                .code,
            "CONTROL_INVALID_INPUT"
        );
        assert_eq!(
            supervisor
                .stream_start("t1", -1, None, sink)
                .unwrap_err()
                .code,
            "ENGINE_NOT_RUNNING"
        );
        assert!(supervisor.stream_stop("t1").is_ok());
    }
}
