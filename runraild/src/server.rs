//! Local IPC server for `runraild` (Unix domain sockets on Unix, restrictive Named Pipes on
//! Windows) with single-instance protection, concurrent RPC dispatch, bounded client limits,
//! and graceful shutdown.

use std::collections::HashMap;
use std::fs::{DirBuilder, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::error::{BridgeError, BridgeResult};
use crate::protocol::{
    DaemonStatus, PingResult, Request, Response, MAX_LINE_BYTES, PROTOCOL_VERSION,
};
use crate::supervisor::{EngineStartInput, EngineSupervisor, EventSink, StreamStop};

const PING_TIMEOUT: Duration = Duration::from_millis(400);
const ACCEPT_POLL: Duration = Duration::from_millis(100);
const MAX_CONCURRENT_CLIENTS: usize = 64;
const MAX_INFLIGHT_RPCS: usize = 64;
const RETAINED_LINE_CAPACITY: usize = 64 * 1024;

#[cfg(unix)]
pub type Listener = UnixListener;
#[cfg(unix)]
type Stream = UnixStream;

#[cfg(windows)]
pub type Listener = win_pipe::WinPipeListener;
#[cfg(windows)]
type Stream = win_pipe::PipeStream;

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub data_dir: PathBuf,
    pub socket_path: PathBuf,
    pub pid_path: PathBuf,
    pub mcp_store_path: PathBuf,
}

impl DaemonConfig {
    pub fn default_paths() -> Result<Self, String> {
        let home = std::env::var_os("HOME")
            .or_else(|| {
                if cfg!(windows) {
                    std::env::var_os("USERPROFILE")
                } else {
                    None
                }
            })
            .map(PathBuf::from)
            .ok_or_else(|| "HOME environment variable is not set".to_string())?;
        let data_dir = home.join(".runrail");
        Ok(Self {
            socket_path: data_dir.join("runraild.sock"),
            pid_path: data_dir.join("runraild.pid"),
            mcp_store_path: data_dir.join("mcp-servers.json"),
            data_dir,
        })
    }
}

pub struct DaemonState {
    pub config: DaemonConfig,
    pub supervisor: Arc<EngineSupervisor>,
    pub started_at: Instant,
    pub shutdown: AtomicBool,
    active_clients: AtomicUsize,
}

impl DaemonState {
    pub fn new(config: DaemonConfig, supervisor: Arc<EngineSupervisor>) -> Arc<Self> {
        Arc::new(Self {
            config,
            supervisor,
            started_at: Instant::now(),
            shutdown: AtomicBool::new(false),
            active_clients: AtomicUsize::new(0),
        })
    }

    pub fn uptime_ms(&self) -> u64 {
        u64::try_from(self.started_at.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    pub fn request_shutdown(&self) {
        self.shutdown.store(true, Ordering::Release);
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutdown.load(Ordering::Acquire)
    }

    pub fn dispatch(&self, request: Request) -> Response {
        let id = request.id;
        match request.method.as_str() {
            "daemon.ping" => {
                let result = PingResult {
                    pid: std::process::id(),
                    version: env!("CARGO_PKG_VERSION").to_string(),
                    protocol: PROTOCOL_VERSION,
                    uptime_ms: self.uptime_ms(),
                };
                match serde_json::to_value(result) {
                    Ok(value) => Response::ok(id, value),
                    Err(_) => Response::err(id, "INTERNAL_ERROR", "failed to encode ping result"),
                }
            }
            "daemon.status" => {
                let result = DaemonStatus {
                    pid: std::process::id(),
                    version: env!("CARGO_PKG_VERSION").to_string(),
                    protocol: PROTOCOL_VERSION,
                    uptime_ms: self.uptime_ms(),
                    socket_path: self.config.socket_path.to_string_lossy().into_owned(),
                    data_dir: self.config.data_dir.to_string_lossy().into_owned(),
                    engine_count: self.supervisor.count(),
                };
                match serde_json::to_value(result) {
                    Ok(value) => Response::ok(id, value),
                    Err(_) => Response::err(id, "INTERNAL_ERROR", "failed to encode daemon status"),
                }
            }
            "engine.list" => match self.supervisor.list() {
                Ok(engines) => Response::ok(id, json!({ "engines": engines })),
                Err(err) => bridge_error_response(id, err),
            },
            "engine.start" => match serde_json::from_value::<EngineStartInput>(request.params) {
                Ok(input) => match self.supervisor.start(input) {
                    Ok(value) => Response::ok(id, value),
                    Err(err) => bridge_error_response(id, err),
                },
                Err(_) => Response::err(
                    id,
                    "CONTROL_INVALID_INPUT",
                    "engine start parameters are invalid",
                ),
            },
            "engine.stop" => {
                let engine_id = match require_string_param(&request.params, "engineId") {
                    Ok(value) => value,
                    Err(err) => return bridge_error_response(id, err),
                };
                match self.supervisor.stop(engine_id) {
                    Ok(()) => Response::ok(id, json!({ "stopped": true })),
                    Err(err) => bridge_error_response(id, err),
                }
            }
            "engine.health" => {
                let engine_id = match require_string_param(&request.params, "engineId") {
                    Ok(value) => value,
                    Err(err) => return bridge_error_response(id, err),
                };
                match self.supervisor.health(engine_id) {
                    Ok(value) => Response::ok(id, value),
                    Err(err) => bridge_error_response(id, err),
                }
            }
            "engine.rpc" => {
                let engine_id = match require_string_param(&request.params, "engineId") {
                    Ok(value) => value,
                    Err(err) => return bridge_error_response(id, err),
                };
                let method = match require_string_param(&request.params, "method") {
                    Ok(value) => value,
                    Err(err) => return bridge_error_response(id, err),
                };
                let params = request
                    .params
                    .get("params")
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match self.supervisor.rpc(engine_id, method, params) {
                    Ok(value) => Response::ok(id, value),
                    Err(err) => bridge_error_response(id, err),
                }
            }
            "daemon.shutdown" => {
                self.request_shutdown();
                Response::ok(id, json!({ "stopping": true }))
            }
            _ => Response::err(id, "METHOD_NOT_FOUND", "unknown daemon method"),
        }
    }
}

struct CounterGuard(Arc<AtomicUsize>);

impl CounterGuard {
    fn try_acquire(counter: &Arc<AtomicUsize>, limit: usize) -> Option<Self> {
        let mut current = counter.load(Ordering::Acquire);
        loop {
            if current >= limit {
                return None;
            }
            match counter.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Self(Arc::clone(counter))),
                Err(next) => current = next,
            }
        }
    }
}

impl Drop for CounterGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

struct ClientSlot(Arc<DaemonState>);

impl ClientSlot {
    fn try_acquire(state: &Arc<DaemonState>) -> Option<Self> {
        let mut current = state.active_clients.load(Ordering::Acquire);
        loop {
            if current >= MAX_CONCURRENT_CLIENTS {
                return None;
            }
            match state.active_clients.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Self(Arc::clone(state))),
                Err(next) => current = next,
            }
        }
    }
}

impl Drop for ClientSlot {
    fn drop(&mut self) {
        self.0.active_clients.fetch_sub(1, Ordering::Release);
    }
}

fn is_async_method(method: &str) -> bool {
    matches!(
        method,
        "engine.rpc" | "engine.start" | "engine.stop" | "engine.health"
    )
}

fn bridge_error_response(id: Option<Value>, err: BridgeError) -> Response {
    Response::err(id, err.code, err.message)
}

fn require_string_param<'a>(params: &'a Value, key: &str) -> BridgeResult<&'a str> {
    params
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", format!("{key} is required")))
}

fn connect_stream(socket_path: &Path) -> std::io::Result<Stream> {
    #[cfg(unix)]
    {
        UnixStream::connect(socket_path)
    }
    #[cfg(windows)]
    {
        win_pipe::PipeStream::connect(socket_path)
    }
}

/// Checks whether another live `runraild` instance is already listening on `socket_path`.
pub fn ping_existing(socket_path: &Path) -> Option<PingResult> {
    let mut stream = connect_stream(socket_path).ok()?;
    let _ = stream.set_read_timeout(Some(PING_TIMEOUT));
    let _ = stream.set_write_timeout(Some(PING_TIMEOUT));
    let req = serde_json::to_string(&Request {
        id: Some(json!("probe")),
        method: "daemon.ping".to_string(),
        params: Value::Object(serde_json::Map::new()),
    })
    .ok()?;
    stream.write_all(req.as_bytes()).ok()?;
    stream.write_all(b"\n").ok()?;
    stream.flush().ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    let read = reader.by_ref().take(64 * 1024).read_line(&mut line).ok()?;
    if read == 0 {
        return None;
    }
    let response: Response = serde_json::from_str(line.trim()).ok()?;
    if !response.ok {
        return None;
    }
    serde_json::from_value(response.result?).ok()
}

fn ensure_dir_0700(dir: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|err| format!("failed to create directory {}: {err}", dir.display()))?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|err| format!("failed to chmod directory {}: {err}", dir.display()))?;
    }
    #[cfg(not(unix))]
    {
        DirBuilder::new()
            .recursive(true)
            .create(dir)
            .map_err(|err| format!("failed to create directory {}: {err}", dir.display()))?;
    }
    Ok(())
}

fn write_pid_atomic(pid_path: &Path, pid: u32) -> Result<(), String> {
    let parent = pid_path
        .parent()
        .ok_or_else(|| format!("pid path has no parent: {}", pid_path.display()))?;
    ensure_dir_0700(parent)?;
    let tmp = pid_path.with_extension(format!("pid.{pid}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(&tmp)
        .map_err(|err| format!("failed to create temp pid file: {err}"))?;
    let content = format!("{pid}\n");
    if let Err(err) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("failed to write temp pid file: {err}"));
    }
    drop(file);
    if let Err(err) = std::fs::rename(&tmp, pid_path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("failed to commit pid file: {err}"));
    }
    Ok(())
}

#[cfg(unix)]
pub fn bind_listener(config: &DaemonConfig) -> Result<Listener, String> {
    let socket_parent = config.socket_path.parent().ok_or_else(|| {
        format!(
            "socket path has no parent: {}",
            config.socket_path.display()
        )
    })?;
    ensure_dir_0700(socket_parent)?;
    ensure_dir_0700(&config.data_dir)?;

    if config.socket_path.exists() {
        if let Some(existing) = ping_existing(&config.socket_path) {
            return Err(format!(
                "runraild is already running (pid {}, socket {})",
                existing.pid,
                config.socket_path.display()
            ));
        }
        // Stale socket left by a crashed process: remove and rebind.
        std::fs::remove_file(&config.socket_path)
            .map_err(|err| format!("failed to remove stale socket: {err}"))?;
    }

    let listener = UnixListener::bind(&config.socket_path)
        .map_err(|err| format!("failed to bind {}: {err}", config.socket_path.display()))?;
    std::fs::set_permissions(&config.socket_path, std::fs::Permissions::from_mode(0o600)).map_err(
        |err| {
            format!(
                "failed to chmod socket {}: {err}",
                config.socket_path.display()
            )
        },
    )?;
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("failed to set socket nonblocking: {err}"))?;
    write_pid_atomic(&config.pid_path, std::process::id())?;
    Ok(listener)
}

#[cfg(windows)]
pub fn bind_listener(config: &DaemonConfig) -> Result<Listener, String> {
    ensure_dir_0700(&config.data_dir)?;
    if let Some(existing) = ping_existing(&config.socket_path) {
        return Err(format!(
            "runraild is already running (pid {}, socket {})",
            existing.pid,
            config.socket_path.display()
        ));
    }
    let listener = win_pipe::WinPipeListener::bind(&config.socket_path)?;
    write_pid_atomic(&config.pid_path, std::process::id())?;
    Ok(listener)
}

fn write_line(writer: &Mutex<Stream>, line: &str) -> bool {
    let Ok(mut stream) = writer.lock() else {
        return false;
    };
    stream.write_all(line.as_bytes()).is_ok()
        && stream.write_all(b"\n").is_ok()
        && stream.flush().is_ok()
}

fn send_response(writer: &Mutex<Stream>, response: &Response) -> bool {
    let Ok(encoded) = serde_json::to_string(response) else {
        return false;
    };
    write_line(writer, &encoded)
}

fn handle_client(stream: Stream, state: Arc<DaemonState>, _slot: ClientSlot) {
    #[cfg(unix)]
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let writer = match stream.try_clone() {
        Ok(clone) => Arc::new(Mutex::new(clone)),
        Err(_) => return,
    };
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    let mut active_streams: HashMap<String, Arc<StreamStop>> = HashMap::new();
    let inflight = Arc::new(AtomicUsize::new(0));

    loop {
        if state.is_shutting_down() {
            break;
        }
        if line.capacity() > RETAINED_LINE_CAPACITY {
            line = String::new();
        } else {
            line.clear();
        }
        let read = match reader
            .by_ref()
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_line(&mut line)
        {
            Ok(0) => break,
            Ok(count) => count,
            Err(_) => break,
        };
        if read > MAX_LINE_BYTES {
            let _ = send_response(
                &writer,
                &Response::err(None, "REQUEST_TOO_LARGE", "request line exceeds 1 MiB"),
            );
            break;
        }
        let request = match serde_json::from_str::<Request>(line.trim()) {
            Ok(request) => request,
            Err(_) => {
                if !send_response(
                    &writer,
                    &Response::err(None, "INVALID_JSON", "invalid JSON request"),
                ) {
                    break;
                }
                continue;
            }
        };

        if request.method == "engine.stream.start" {
            let id = request.id;
            let engine_id = match require_string_param(&request.params, "engineId") {
                Ok(value) => value.to_string(),
                Err(err) => {
                    if !send_response(&writer, &bridge_error_response(id, err)) {
                        break;
                    }
                    continue;
                }
            };
            let after_seq = request
                .params
                .get("afterSeq")
                .and_then(Value::as_i64)
                .unwrap_or(-1);
            let after_live_seq = request.params.get("afterLiveSeq").and_then(Value::as_u64);
            let sink_writer = Arc::clone(&writer);
            let sink: EventSink = Arc::new(move |event_line| write_line(&sink_writer, &event_line));
            let resp =
                match state
                    .supervisor
                    .stream_start(&engine_id, after_seq, after_live_seq, sink)
                {
                    Ok(handle) => {
                        active_streams.insert(engine_id, handle);
                        Response::ok(id, json!({ "streaming": true }))
                    }
                    Err(err) => bridge_error_response(id, err),
                };
            if !send_response(&writer, &resp) {
                break;
            }
            continue;
        }

        if request.method == "engine.stream.stop" {
            let id = request.id;
            let engine_id = match require_string_param(&request.params, "engineId") {
                Ok(value) => value.to_string(),
                Err(err) => {
                    if !send_response(&writer, &bridge_error_response(id, err)) {
                        break;
                    }
                    continue;
                }
            };
            active_streams.remove(&engine_id);
            let resp = match state.supervisor.stream_stop(&engine_id) {
                Ok(()) => Response::ok(id, json!({ "stopped": true })),
                Err(err) => bridge_error_response(id, err),
            };
            if !send_response(&writer, &resp) {
                break;
            }
            continue;
        }

        // Dispatch potentially long-running engine calls on a bounded worker thread so a
        // turn-bearing RPC never blocks `turn.cancel`, `engine.stop`, or stream control frames
        // multiplexed over the same socket connection.
        if is_async_method(&request.method) {
            let Some(guard) = CounterGuard::try_acquire(&inflight, MAX_INFLIGHT_RPCS) else {
                if !send_response(
                    &writer,
                    &Response::err(
                        request.id,
                        "DAEMON_BUSY",
                        "too many concurrent engine requests",
                    ),
                ) {
                    break;
                }
                continue;
            };
            let worker_state = Arc::clone(&state);
            let worker_writer = Arc::clone(&writer);
            let spawned = thread::Builder::new()
                .name("runraild-rpc".into())
                .spawn(move || {
                    let _guard = guard;
                    let response = worker_state.dispatch(request);
                    let _ = send_response(&worker_writer, &response);
                });
            if spawned.is_err()
                && !send_response(
                    &writer,
                    &Response::err(None, "DAEMON_BUSY", "could not spawn request worker"),
                )
            {
                break;
            }
            continue;
        }

        let response = state.dispatch(request);
        if !send_response(&writer, &response) {
            break;
        }
        if state.is_shutting_down() {
            break;
        }
    }

    for (engine_id, handle) in active_streams {
        state.supervisor.stream_stop_if(&engine_id, &handle);
    }
}

#[cfg(unix)]
pub fn serve(listener: Listener, state: Arc<DaemonState>) {
    while !state.is_shutting_down() {
        match listener.accept() {
            Ok((stream, _)) => {
                let Some(slot) = ClientSlot::try_acquire(&state) else {
                    drop(stream);
                    continue;
                };
                let conn_state = Arc::clone(&state);
                let _ = thread::Builder::new()
                    .name("runraild-client".into())
                    .spawn(move || handle_client(stream, conn_state, slot));
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(ACCEPT_POLL);
            }
            Err(_) => {
                thread::sleep(ACCEPT_POLL);
            }
        }
    }

    state.supervisor.stop_all();
    let _ = std::fs::remove_file(&state.config.socket_path);
    let _ = std::fs::remove_file(&state.config.pid_path);
}

#[cfg(windows)]
pub fn serve(mut listener: Listener, state: Arc<DaemonState>) {
    while !state.is_shutting_down() {
        match listener.accept_poll(ACCEPT_POLL) {
            Ok(Some(stream)) => {
                let Some(slot) = ClientSlot::try_acquire(&state) else {
                    drop(stream);
                    continue;
                };
                let conn_state = Arc::clone(&state);
                let _ = thread::Builder::new()
                    .name("runraild-client".into())
                    .spawn(move || handle_client(stream, conn_state, slot));
            }
            Ok(None) => {}
            Err(_) => {
                thread::sleep(ACCEPT_POLL);
            }
        }
    }

    state.supervisor.stop_all();
    let _ = std::fs::remove_file(&state.config.pid_path);
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod win_pipe {
    use std::io::{self, Read, Write};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_IO_PENDING,
        ERROR_OPERATION_ABORTED, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ,
        GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE,
        FILE_FLAG_OVERLAPPED, FILE_SHARE_NONE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, ResetEvent, WaitForSingleObject, INFINITE,
    };

    const PIPE_BUFFER_BYTES: u32 = 64 * 1024;
    const MAX_IO_CHUNK: usize = 1024 * 1024;
    // Owner Rights (OW), SYSTEM (SY), Built-in Administrators (BA). Never Everyone or Users.
    const PIPE_SDDL: &str = "D:(A;;GA;;;OW)(A;;GA;;;SY)(A;;GA;;;BA)";

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn timeout_to_ms(timeout: Option<Duration>) -> u32 {
        timeout
            .map(|d| u32::try_from(d.as_millis()).unwrap_or(INFINITE - 1))
            .unwrap_or(INFINITE)
    }

    /// Derives a deterministic local Named Pipe path from `socket_path`.
    /// Must match `daemon_client.rs::pipe_name_for_path`.
    pub(crate) fn pipe_name_for_path(socket_path: &Path) -> String {
        let normalized = socket_path
            .to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase();
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in normalized.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        format!(r"\\.\pipe\runrail-{hash:016x}-runraild")
    }

    struct EventHandle(HANDLE);

    impl EventHandle {
        fn new_manual() -> io::Result<Self> {
            // SAFETY: null security attributes & name create an unnamed, non-inheritable event.
            let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        fn reset(&self) {
            // SAFETY: `self.0` is a valid event handle owned by `self`.
            unsafe {
                ResetEvent(self.0);
            }
        }
    }

    impl Drop for EventHandle {
        fn drop(&mut self) {
            // SAFETY: `self.0` is a valid, uniquely owned handle.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    struct PipeHandle {
        raw: HANDLE,
        closed: AtomicBool,
        read_timeout_ms: AtomicU32,
        write_timeout_ms: AtomicU32,
    }

    // SAFETY: Win32 pipe handles are thread-safe kernel objects; overlapped I/O uses a separate
    // `OVERLAPPED` + event per operation, and `CloseHandle` runs only when the last `Arc` drops.
    unsafe impl Send for PipeHandle {}
    unsafe impl Sync for PipeHandle {}

    impl PipeHandle {
        fn new(raw: HANDLE) -> Arc<Self> {
            Arc::new(Self {
                raw,
                closed: AtomicBool::new(false),
                read_timeout_ms: AtomicU32::new(INFINITE),
                write_timeout_ms: AtomicU32::new(INFINITE),
            })
        }

        fn is_closed(&self) -> bool {
            self.closed.load(Ordering::Acquire)
        }
    }

    impl Drop for PipeHandle {
        fn drop(&mut self) {
            self.closed.store(true, Ordering::Release);
            // SAFETY: `self.raw` is a valid handle owned uniquely on final drop.
            unsafe {
                CancelIoEx(self.raw, std::ptr::null());
                CloseHandle(self.raw);
            }
        }
    }

    #[derive(Clone)]
    pub struct PipeStream {
        handle: Arc<PipeHandle>,
    }

    impl PipeStream {
        pub fn connect(socket_path: &Path) -> io::Result<Self> {
            let name = pipe_name_for_path(socket_path);
            let wide = to_wide(&name);
            // SAFETY: `wide` is null-terminated; non-inheritable overlapped handle.
            let raw = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE,
                    FILE_SHARE_NONE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OVERLAPPED,
                    std::ptr::null_mut(),
                )
            };
            if raw == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            Ok(Self {
                handle: PipeHandle::new(raw),
            })
        }

        fn from_raw(raw: HANDLE) -> Self {
            Self {
                handle: PipeHandle::new(raw),
            }
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(self.clone())
        }

        pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
            self.handle
                .read_timeout_ms
                .store(timeout_to_ms(timeout), Ordering::Release);
            Ok(())
        }

        pub fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
            self.handle
                .write_timeout_ms
                .store(timeout_to_ms(timeout), Ordering::Release);
            Ok(())
        }

        fn wait_overlapped(
            &self,
            overlapped: &OVERLAPPED,
            event: &EventHandle,
            wait_ms: u32,
        ) -> io::Result<usize> {
            // SAFETY: `event.0` is a valid manual-reset event bound to `overlapped`.
            let wait_res = unsafe { WaitForSingleObject(event.0, wait_ms) };
            if wait_res == WAIT_TIMEOUT {
                // SAFETY: Cancel and drain the specific overlapped operation before returning
                // so the kernel cannot touch the caller's stack buffer after return.
                unsafe {
                    CancelIoEx(self.handle.raw, overlapped);
                    let mut transferred: u32 = 0;
                    GetOverlappedResult(self.handle.raw, overlapped, &mut transferred, 1);
                }
                return Err(io::Error::new(io::ErrorKind::TimedOut, "pipe I/O timed out"));
            }
            if wait_res != WAIT_OBJECT_0 {
                return Err(io::Error::last_os_error());
            }
            let mut transferred: u32 = 0;
            // SAFETY: wait completed for `overlapped`; read result synchronously.
            let ok = unsafe {
                GetOverlappedResult(self.handle.raw, overlapped, &mut transferred, 0)
            };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if matches!(
                    err,
                    ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED | ERROR_OPERATION_ABORTED
                ) {
                    return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
                }
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            Ok(transferred as usize)
        }
    }

    impl Read for PipeStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if buf.is_empty() || self.handle.is_closed() {
                return Ok(0);
            }
            let event = EventHandle::new_manual()?;
            event.reset();
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = event.0;
            let len = u32::try_from(buf.len().min(MAX_IO_CHUNK)).unwrap_or(u32::MAX);
            let mut read: u32 = 0;
            // SAFETY: `buf` is valid for `len` bytes until overlapped completion is awaited.
            let ok = unsafe {
                ReadFile(
                    self.handle.raw,
                    buf.as_mut_ptr(),
                    len,
                    &mut read,
                    &mut overlapped,
                )
            };
            if ok != 0 {
                return Ok(read as usize);
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_IO_PENDING {
                let wait_ms = self.handle.read_timeout_ms.load(Ordering::Acquire);
                return match self.wait_overlapped(&overlapped, &event, wait_ms) {
                    Ok(n) => Ok(n),
                    Err(e) if e.kind() == io::ErrorKind::BrokenPipe => Ok(0),
                    Err(e) => Err(e),
                };
            }
            if matches!(err, ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED) {
                return Ok(0);
            }
            Err(io::Error::from_raw_os_error(err as i32))
        }
    }

    impl Write for PipeStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            if self.handle.is_closed() {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
            }
            let event = EventHandle::new_manual()?;
            event.reset();
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = event.0;
            let len = u32::try_from(buf.len().min(MAX_IO_CHUNK)).unwrap_or(u32::MAX);
            let mut written: u32 = 0;
            // SAFETY: `buf` is valid for `len` bytes until overlapped completion is awaited.
            let ok = unsafe {
                WriteFile(
                    self.handle.raw,
                    buf.as_ptr(),
                    len,
                    &mut written,
                    &mut overlapped,
                )
            };
            if ok != 0 {
                return Ok(written as usize);
            }
            let err = unsafe { GetLastError() };
            if err == ERROR_IO_PENDING {
                let wait_ms = self.handle.write_timeout_ms.load(Ordering::Acquire);
                return self.wait_overlapped(&overlapped, &event, wait_ms);
            }
            if matches!(err, ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED) {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "pipe closed"));
            }
            Err(io::Error::from_raw_os_error(err as i32))
        }

        fn flush(&mut self) -> io::Result<()> {
            if self.handle.is_closed() {
                return Ok(());
            }
            // SAFETY: `self.handle.raw` is a valid pipe handle.
            let ok = unsafe { FlushFileBuffers(self.handle.raw) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if matches!(err, ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED) {
                    return Ok(());
                }
                return Err(io::Error::from_raw_os_error(err as i32));
            }
            Ok(())
        }
    }

    fn create_pipe_instance(wide_name: &[u16], first: bool) -> Result<HANDLE, String> {
        let wide_sddl = to_wide(PIPE_SDDL);
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        // SAFETY: `wide_sddl` is a null-terminated SDDL string; on success `sd` is freed with
        // `LocalFree` after `CreateNamedPipeW` copies it into the kernel object.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide_sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(format!(
                "failed to build named pipe security descriptor: {}",
                io::Error::last_os_error()
            ));
        }

        let sa = SECURITY_ATTRIBUTES {
            nLength: u32::try_from(std::mem::size_of::<SECURITY_ATTRIBUTES>()).unwrap_or(0),
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
        if first {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        // SAFETY: `wide_name` is null-terminated; `sa` and `sd` remain valid for the duration
        // of `CreateNamedPipeW`.
        let handle = unsafe {
            CreateNamedPipeW(
                wide_name.as_ptr(),
                open_mode,
                pipe_mode,
                PIPE_UNLIMITED_INSTANCES,
                PIPE_BUFFER_BYTES,
                PIPE_BUFFER_BYTES,
                0,
                &sa,
            )
        };
        // SAFETY: `sd` was allocated by `ConvertStringSecurityDescriptorToSecurityDescriptorW`.
        unsafe {
            LocalFree(sd);
        }
        if handle == INVALID_HANDLE_VALUE {
            return Err(format!(
                "failed to create named pipe: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(handle)
    }

    pub struct WinPipeListener {
        wide_name: Vec<u16>,
        current_handle: HANDLE,
        event: EventHandle,
        overlapped: Box<OVERLAPPED>,
        connect_pending: bool,
    }

    // SAFETY: `WinPipeListener` owns its handle and overlapped state exclusively and is moved
    // to a single server thread.
    unsafe impl Send for WinPipeListener {}

    impl WinPipeListener {
        pub fn bind(socket_path: &Path) -> Result<Self, String> {
            let name = pipe_name_for_path(socket_path);
            let wide_name = to_wide(&name);
            let current_handle = create_pipe_instance(&wide_name, true)?;
            let event = EventHandle::new_manual().map_err(|err| {
                unsafe {
                    CloseHandle(current_handle);
                }
                format!("failed to create named pipe accept event: {err}")
            })?;
            let overlapped = Box::new(unsafe { std::mem::zeroed() });
            Ok(Self {
                wide_name,
                current_handle,
                event,
                overlapped,
                connect_pending: false,
            })
        }

        pub fn accept_poll(&mut self, timeout: Duration) -> io::Result<Option<PipeStream>> {
            if !self.connect_pending {
                self.event.reset();
                *self.overlapped = unsafe { std::mem::zeroed() };
                self.overlapped.hEvent = self.event.0;
                // SAFETY: `self.current_handle` is a valid listening pipe instance and
                // `self.overlapped` is heap-pinned for the lifetime of the pending call.
                let ok = unsafe { ConnectNamedPipe(self.current_handle, &mut *self.overlapped) };
                if ok != 0 {
                    return self.take_connected();
                }
                let err = unsafe { GetLastError() };
                if err == ERROR_PIPE_CONNECTED {
                    return self.take_connected();
                }
                if err != ERROR_IO_PENDING {
                    return Err(io::Error::from_raw_os_error(err as i32));
                }
                self.connect_pending = true;
            }

            let wait_ms = u32::try_from(timeout.as_millis()).unwrap_or(100);
            // SAFETY: `self.event.0` is valid while `self.connect_pending` is true.
            let wait_res = unsafe { WaitForSingleObject(self.event.0, wait_ms) };
            if wait_res == WAIT_TIMEOUT {
                return Ok(None);
            }
            self.connect_pending = false;
            if wait_res != WAIT_OBJECT_0 {
                return Err(io::Error::last_os_error());
            }
            let mut transferred: u32 = 0;
            let ok = unsafe {
                GetOverlappedResult(
                    self.current_handle,
                    &*self.overlapped,
                    &mut transferred,
                    0,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            self.take_connected()
        }

        fn take_connected(&mut self) -> io::Result<Option<PipeStream>> {
            let connected = self.current_handle;
            let next = create_pipe_instance(&self.wide_name, false).map_err(|msg| {
                unsafe {
                    CloseHandle(connected);
                }
                io::Error::other(msg)
            })?;
            self.current_handle = next;
            Ok(Some(PipeStream::from_raw(connected)))
        }
    }

    impl Drop for WinPipeListener {
        fn drop(&mut self) {
            if self.connect_pending {
                // SAFETY: Cancel and drain pending `ConnectNamedPipe` before freeing `overlapped`
                // and closing `current_handle`.
                unsafe {
                    CancelIoEx(self.current_handle, &*self.overlapped);
                    let mut transferred: u32 = 0;
                    GetOverlappedResult(
                        self.current_handle,
                        &*self.overlapped,
                        &mut transferred,
                        1,
                    );
                }
            }
            unsafe {
                CloseHandle(self.current_handle);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_config() -> DaemonConfig {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        #[cfg(unix)]
        let base = PathBuf::from("/tmp");
        #[cfg(not(unix))]
        let base = std::env::temp_dir();
        let dir = base.join(format!("runraild-test-{}-{id}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        DaemonConfig {
            socket_path: dir.join("runraild.sock"),
            pid_path: dir.join("runraild.pid"),
            mcp_store_path: dir.join("mcp-servers.json"),
            data_dir: dir,
        }
    }

    fn send_rpc(socket_path: &Path, req: Value) -> Response {
        let mut stream = connect_stream(socket_path).expect("connect to daemon");
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let encoded = serde_json::to_string(&req).unwrap();
        stream.write_all(encoded.as_bytes()).unwrap();
        stream.write_all(b"\n").unwrap();
        stream.flush().unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        serde_json::from_str(line.trim()).unwrap()
    }

    #[test]
    fn binds_serves_rpc_cleans_up_on_shutdown() {
        let config = temp_config();
        let listener = bind_listener(&config).expect("bind listener");
        #[cfg(unix)]
        {
            let mode = std::fs::metadata(&config.socket_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
        assert!(config.pid_path.is_file());

        let supervisor = EngineSupervisor::new(config.data_dir.clone());
        let state = DaemonState::new(config.clone(), supervisor);
        let server_state = Arc::clone(&state);
        let handle = thread::spawn(move || serve(listener, server_state));

        let ping = send_rpc(
            &config.socket_path,
            json!({ "id": 1, "method": "daemon.ping" }),
        );
        assert!(ping.ok);
        assert_eq!(ping.result.unwrap()["protocol"], PROTOCOL_VERSION);

        let status = send_rpc(
            &config.socket_path,
            json!({ "id": 2, "method": "daemon.status" }),
        );
        assert!(status.ok);
        assert_eq!(status.result.unwrap()["engineCount"], 0);

        let list = send_rpc(
            &config.socket_path,
            json!({ "id": 3, "method": "engine.list" }),
        );
        assert!(list.ok);
        assert_eq!(list.result.unwrap()["engines"], json!([]));

        let unknown = send_rpc(&config.socket_path, json!({ "id": 4, "method": "no.such" }));
        assert!(!unknown.ok);
        assert_eq!(unknown.error.unwrap().code, "METHOD_NOT_FOUND");

        assert!(bind_listener(&config).is_err());

        let bye = send_rpc(
            &config.socket_path,
            json!({ "id": 5, "method": "daemon.shutdown" }),
        );
        assert!(bye.ok);
        handle.join().unwrap();

        #[cfg(unix)]
        assert!(!config.socket_path.exists());
        assert!(!config.pid_path.exists());
        let _ = std::fs::remove_dir_all(&config.data_dir);
    }

    #[cfg(unix)]
    #[test]
    fn replaces_stale_socket_file() {
        let config = temp_config();
        ensure_dir_0700(&config.data_dir).unwrap();
        let dead = UnixListener::bind(&config.socket_path).unwrap();
        drop(dead);
        assert!(config.socket_path.exists());

        let listener = bind_listener(&config).expect("should replace stale socket");
        let supervisor = EngineSupervisor::new(config.data_dir.clone());
        let state = DaemonState::new(config.clone(), supervisor);
        state.request_shutdown();
        serve(listener, state);
        let _ = std::fs::remove_dir_all(&config.data_dir);
    }

    #[test]
    fn dispatches_daemon_and_engine_methods() {
        let config = temp_config();
        let supervisor = EngineSupervisor::new(config.data_dir.clone());
        let state = DaemonState::new(config, supervisor);

        let ping = state.dispatch(Request {
            id: Some(json!(1)),
            method: "daemon.ping".into(),
            params: json!({}),
        });
        assert!(ping.ok);
        assert_eq!(ping.result.unwrap()["protocol"], PROTOCOL_VERSION);

        let status = state.dispatch(Request {
            id: Some(json!(2)),
            method: "daemon.status".into(),
            params: json!({}),
        });
        assert!(status.ok);
        assert_eq!(status.result.unwrap()["engineCount"], 0);

        let list = state.dispatch(Request {
            id: Some(json!(3)),
            method: "engine.list".into(),
            params: json!({}),
        });
        assert!(list.ok);
        assert_eq!(list.result.unwrap()["engines"], json!([]));

        let bad_start = state.dispatch(Request {
            id: Some(json!(4)),
            method: "engine.start".into(),
            params: json!({ "engineId": "../bad" }),
        });
        assert!(!bad_start.ok);
        assert_eq!(bad_start.error.unwrap().code, "CONTROL_INVALID_INPUT");

        let missing_id = state.dispatch(Request {
            id: Some(json!(5)),
            method: "engine.stop".into(),
            params: json!({}),
        });
        assert!(!missing_id.ok);
        assert_eq!(missing_id.error.unwrap().code, "CONTROL_INVALID_INPUT");

        let not_running = state.dispatch(Request {
            id: Some(json!(6)),
            method: "engine.health".into(),
            params: json!({ "engineId": "t1" }),
        });
        assert!(!not_running.ok);
        assert_eq!(not_running.error.unwrap().code, "ENGINE_NOT_RUNNING");

        let bad_rpc = state.dispatch(Request {
            id: Some(json!(7)),
            method: "engine.rpc".into(),
            params: json!({ "engineId": "t1", "method": "../bad" }),
        });
        assert!(!bad_rpc.ok);
        assert_eq!(bad_rpc.error.unwrap().code, "CONTROL_INVALID_METHOD");

        let unknown = state.dispatch(Request {
            id: Some(json!(8)),
            method: "no.such".into(),
            params: json!({}),
        });
        assert!(!unknown.ok);
        assert_eq!(unknown.error.unwrap().code, "METHOD_NOT_FOUND");

        let shutdown = state.dispatch(Request {
            id: Some(json!(9)),
            method: "daemon.shutdown".into(),
            params: json!({}),
        });
        assert!(shutdown.ok);
        assert!(state.is_shutting_down());
    }

    #[test]
    fn counter_guard_enforces_bound_and_releases() {
        let counter = Arc::new(AtomicUsize::new(0));
        let g1 = CounterGuard::try_acquire(&counter, 2).unwrap();
        let g2 = CounterGuard::try_acquire(&counter, 2).unwrap();
        assert!(CounterGuard::try_acquire(&counter, 2).is_none());
        drop(g1);
        assert!(CounterGuard::try_acquire(&counter, 2).is_some());
        drop(g2);
        assert_eq!(counter.load(Ordering::Acquire), 0);
    }

    #[test]
    fn classifies_async_methods() {
        assert!(is_async_method("engine.rpc"));
        assert!(is_async_method("engine.start"));
        assert!(is_async_method("engine.stop"));
        assert!(is_async_method("engine.health"));
        assert!(!is_async_method("daemon.ping"));
        assert!(!is_async_method("daemon.shutdown"));
        assert!(!is_async_method("engine.stream.start"));
    }
}
