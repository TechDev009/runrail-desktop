use crate::error::{BridgeError, BridgeResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Hard cap on a single JSON-RPC line read from an `fcg mcp` worker (4 MiB).
/// Mirrors `fcg`'s own bounded RPC frame limit (Security Gate S2).
pub const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Maximum concurrent persistent `fcg mcp` workers across worktrees (LRU evicted).
pub const MAX_WORKERS: usize = 4;

/// Idle worker time-to-live before automatic shutdown (Performance Gate P5).
pub const IDLE_TTL: Duration = Duration::from_secs(300);

/// Explicit allowlist of non-secret environment variables forwarded to `fcg` subprocesses.
/// All other ambient variables (API keys, tokens, relay secrets) are cleared (Security Gate S2/S4).
#[cfg(unix)]
const SAFE_ENV_ALLOWLIST: &[&str] = &["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR"];

#[cfg(windows)]
const SAFE_ENV_ALLOWLIST: &[&str] = &["PATH", "USERPROFILE", "SystemRoot", "TEMP", "TMP"];

const INSTALL_HINT: &str = "brew install TechDev009/tap/fcg";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FcgStatusResponse {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub freshness: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Value>,
}

/// Resolves an independent `fcg` executable without coupling or bundling `fcg` into Runrail.
pub fn resolve_fcg_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("RUNRAIL_FCG_BIN") {
        let candidate = PathBuf::from(explicit.trim());
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }

    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            let candidate = dir.join(binary_name());
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }

    #[cfg(unix)]
    {
        let mut standard = vec![
            PathBuf::from("/opt/homebrew/bin/fcg"),
            PathBuf::from("/usr/local/bin/fcg"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            standard.push(PathBuf::from(&home).join(".local/bin/fcg"));
            standard.push(PathBuf::from(home).join(".cargo/bin/fcg"));
        }
        for candidate in standard {
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }

    None
}

fn binary_name() -> &'static str {
    #[cfg(windows)]
    {
        "fcg.exe"
    }
    #[cfg(not(windows))]
    {
        "fcg"
    }
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Constructs an `fcg mcp` command with a scrubbed environment (`env_clear()` + safe allowlist).
pub fn build_fcg_command(bin: &Path, canonical_root: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.arg("mcp").arg(canonical_root);
    cmd.env_clear();
    for key in SAFE_ENV_ALLOWLIST {
        if let Ok(value) = std::env::var(key) {
            cmd.env(key, value);
        }
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}


/// Constructs an arbitrary `fcg` CLI command with a scrubbed environment (`env_clear()` + allowlist).
pub fn build_fcg_cli_command(bin: &Path, args: &[String]) -> Command {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    cmd.env_clear();
    for key in SAFE_ENV_ALLOWLIST {
        if let Ok(value) = std::env::var(key) {
            cmd.env(key, value);
        }
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

/// Validates and bounds raw bytes read from an `fcg` CLI subprocess.
pub fn read_bounded_bytes(bytes: &[u8], max_bytes: usize) -> BridgeResult<Vec<u8>> {
    if bytes.len() > max_bytes {
        return Err(BridgeError::new(
            "FCG_FRAME_TOO_LARGE",
            "fcg output exceeded maximum frame size",
        ));
    }
    Ok(bytes.to_vec())
}

/// Reads a single newline-delimited JSON-RPC frame while enforcing a hard byte cap.
pub fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> Result<String, BridgeError> {
    let mut buf = Vec::with_capacity(1024);
    loop {
        let available = reader.fill_buf().map_err(|_| {
            BridgeError::new("FCG_IO_ERROR", "failed reading response from fcg worker")
        })?;
        if available.is_empty() {
            if buf.is_empty() {
                return Err(BridgeError::new(
                    "FCG_CLOSED",
                    "fcg worker closed its connection",
                ));
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len() + pos > max_bytes {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "fcg response exceeded maximum frame size",
                ));
            }
            buf.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            break;
        } else {
            if buf.len() + available.len() > max_bytes {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "fcg response exceeded maximum frame size",
                ));
            }
            buf.extend_from_slice(available);
            let len = available.len();
            reader.consume(len);
        }
    }
    String::from_utf8(buf).map_err(|_| {
        BridgeError::new("FCG_INVALID_UTF8", "fcg worker returned non-UTF-8 output")
    })
}

struct FcgWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    server_version: Option<String>,
    last_used: Instant,
}

impl FcgWorker {
    fn spawn(bin: &Path, canonical_root: &Path) -> BridgeResult<Self> {
        let mut child = build_fcg_command(bin, canonical_root)
            .spawn()
            .map_err(|_| BridgeError::new("FCG_SPAWN_FAILED", "could not start fcg worker"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| BridgeError::new("FCG_SPAWN_FAILED", "missing fcg stdin pipe"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| BridgeError::new("FCG_SPAWN_FAILED", "missing fcg stdout pipe"))?;

        let mut worker = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
            server_version: None,
            last_used: Instant::now(),
        };
        worker.initialize()?;
        Ok(worker)
    }

    fn initialize(&mut self) -> BridgeResult<()> {
        let id = self.take_id();
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {
                    "name": "runrail-desktop",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        });
        let resp = self.send_and_read(&req, id)?;
        self.server_version = resp
            .pointer("/result/serverInfo/version")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        self.write_json(&notif)?;
        Ok(())
    }

    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        id
    }

    fn write_json(&mut self, value: &Value) -> BridgeResult<()> {
        let serialized = serde_json::to_string(value)
            .map_err(|_| BridgeError::new("FCG_ENCODE_ERROR", "could not encode fcg request"))?;
        if serialized.len() > MAX_FRAME_BYTES {
            return Err(BridgeError::new(
                "FCG_FRAME_TOO_LARGE",
                "fcg request exceeded maximum frame size",
            ));
        }
        self.stdin
            .write_all(serialized.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|_| BridgeError::new("FCG_IO_ERROR", "failed writing request to fcg worker"))
    }

    fn send_and_read(&mut self, value: &Value, expected_id: u64) -> BridgeResult<Value> {
        self.write_json(value)?;
        // Read until we receive the matching response ID (skipping any JSON-RPC notifications).
        for _ in 0..32 {
            let line = read_bounded_line(&mut self.stdout, MAX_FRAME_BYTES)?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: Value = serde_json::from_str(trimmed).map_err(|_| {
                BridgeError::new("FCG_INVALID_JSON", "fcg worker returned invalid JSON")
            })?;
            if parsed.get("id").and_then(|v| v.as_u64()) == Some(expected_id) {
                if parsed.get("error").is_some() {
                    return Err(BridgeError::new(
                        "FCG_RPC_ERROR",
                        "fcg tool call returned an error",
                    ));
                }
                self.last_used = Instant::now();
                return Ok(parsed);
            }
        }
        Err(BridgeError::new(
            "FCG_PROTOCOL_ERROR",
            "fcg worker did not return a matching response",
        ))
    }

    fn call_tool(&mut self, tool: &str, arguments: Value) -> BridgeResult<Value> {
        let id = self.take_id();
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": tool,
                "arguments": arguments
            }
        });
        let resp = self.send_and_read(&req, id)?;
        let text = resp
            .pointer("/result/content/0/text")
            .and_then(|v| v.as_str())
            .ok_or_else(|| {
                BridgeError::new("FCG_EMPTY_RESULT", "fcg tool call returned no content")
            })?;
        serde_json::from_str(text).map_err(|_| {
            BridgeError::new("FCG_INVALID_JSON", "fcg tool output was not valid JSON")
        })
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for FcgWorker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct PoolInner {
    workers: HashMap<PathBuf, Arc<Mutex<FcgWorker>>>,
    max_workers: usize,
    idle_ttl: Duration,
    reaping: bool,
}

impl PoolInner {
    fn reap_idle(&mut self) {
        let now = Instant::now();
        let ttl = self.idle_ttl;
        self.workers.retain(|_, worker_arc| {
            if Arc::strong_count(worker_arc) > 1 {
                return true;
            }
            let Ok(mut guard) = worker_arc.try_lock() else {
                return true; // currently executing a request
            };
            guard.is_alive() && now.duration_since(guard.last_used) < ttl
        });
    }

    fn evict_lru_if_full(&mut self) {
        while self.workers.len() >= self.max_workers {
            let oldest_key = self
                .workers
                .iter()
                .filter(|(_, v)| Arc::strong_count(v) == 1)
                .filter_map(|(k, v)| v.try_lock().ok().map(|g| (k.clone(), g.last_used)))
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k);
            let Some(key) = oldest_key else {
                break;
            };
            self.workers.remove(&key);
        }
    }
}

/// Supervised LRU pool of independent `fcg mcp` workers, one per canonical worktree root.
pub struct FcgPool {
    inner: Arc<Mutex<PoolInner>>,
}

impl Default for FcgPool {
    fn default() -> Self {
        Self::new(MAX_WORKERS, IDLE_TTL)
    }
}

impl FcgPool {
    pub fn new(max_workers: usize, idle_ttl: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(PoolInner {
                workers: HashMap::new(),
                max_workers: max_workers.max(1),
                idle_ttl: idle_ttl.max(Duration::from_millis(10)),
                reaping: false,
            })),
        }
    }

    fn canonicalize_root(root: &str) -> BridgeResult<PathBuf> {
        let trimmed = root.trim();
        if trimmed.is_empty() {
            return Err(BridgeError::new(
                "FCG_INVALID_ROOT",
                "workspace root path is empty",
            ));
        }
        let canonical = std::fs::canonicalize(trimmed).map_err(|_| {
            BridgeError::new("FCG_INVALID_ROOT", "workspace root does not exist")
        })?;
        if !canonical.is_dir() {
            return Err(BridgeError::new(
                "FCG_INVALID_ROOT",
                "workspace root is not a directory",
            ));
        }
        crate::approvals::check(&canonical)?;
        Ok(canonical)
    }

    fn get_or_spawn(&self, canonical_root: &Path, bin: &Path) -> BridgeResult<Arc<Mutex<FcgWorker>>> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| BridgeError::new("FCG_LOCK_POISONED", "fcg pool unavailable"))?;
        inner.reap_idle();

        if let Some(existing) = inner.workers.get(canonical_root) {
            return Ok(Arc::clone(existing));
        }

        inner.evict_lru_if_full();
        if inner.workers.len() >= inner.max_workers {
            return Err(BridgeError::new("FCG_BUSY", "All graph workers are in use"));
        }
        if !inner.reaping {
            let pool = Arc::downgrade(&self.inner);
            let mut delay = inner.idle_ttl;
            std::thread::Builder::new().name("fcg-idle".into()).spawn(move || loop {
                std::thread::sleep(delay);
                let Some(pool) = pool.upgrade() else { break };
                let Ok(mut state) = pool.lock() else { break };
                state.reap_idle();
                if state.workers.is_empty() {
                    state.reaping = false;
                    break;
                }
                delay = state.workers.values()
                    .filter_map(|w| w.try_lock().ok())
                    .map(|w| state.idle_ttl.saturating_sub(w.last_used.elapsed()))
                    .filter(|d| !d.is_zero())
                    .min()
                    .unwrap_or(state.idle_ttl);
            }).map_err(|_| BridgeError::new("FCG_SPAWN_FAILED", "Cannot schedule graph cleanup"))?;
            inner.reaping = true;
        }
        let worker = Arc::new(Mutex::new(FcgWorker::spawn(bin, canonical_root)?));
        inner
            .workers
            .insert(canonical_root.to_path_buf(), Arc::clone(&worker));
        Ok(worker)
    }

    fn evict(&self, canonical_root: &Path) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.workers.remove(canonical_root);
        }
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.workers.clear();
        }
    }

    pub fn status(&self, root: &str) -> BridgeResult<FcgStatusResponse> {
        let Some(bin) = resolve_fcg_binary() else {
            return Ok(FcgStatusResponse {
                available: false,
                version: None,
                install_hint: Some(INSTALL_HINT.to_string()),
                freshness: None,
                status: None,
            });
        };
        let canonical_root = Self::canonicalize_root(root)?;
        let worker = self.get_or_spawn(&canonical_root, &bin)?;
        let mut guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LOCK_POISONED", "fcg worker unavailable"))?;
        let version = guard.server_version.clone();
        match guard.call_tool("fcg_status", json!({ "json": true })) {
            Ok(payload) => Ok(FcgStatusResponse {
                available: true,
                version,
                install_hint: None,
                freshness: payload.get("freshness").cloned(),
                status: payload.get("status").cloned(),
            }),
            Err(err) => {
                drop(guard);
                self.evict(&canonical_root);
                Err(err)
            }
        }
    }

    pub fn call_tool(&self, root: &str, tool: &str, arguments: Value) -> BridgeResult<Value> {
        let Some(bin) = resolve_fcg_binary() else {
            return Err(BridgeError::new(
                "FCG_NOT_INSTALLED",
                "fcg is not installed on PATH",
            ));
        };
        let canonical_root = Self::canonicalize_root(root)?;
        let worker = self.get_or_spawn(&canonical_root, &bin)?;
        let mut guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LOCK_POISONED", "fcg worker unavailable"))?;
        match guard.call_tool(tool, arguments) {
            Ok(payload) => Ok(payload),
            Err(err) => {
                drop(guard);
                self.evict(&canonical_root);
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn build_fcg_command_clears_ambient_secrets() {
        // Set a fake secret in the test process and verify build_fcg_command never forwards it.
        std::env::set_var("RUNRAIL_TEST_SECRET_KEY", "sk-super-secret-do-not-leak");
        let cmd = build_fcg_command(Path::new("/usr/local/bin/fcg"), Path::new("/tmp"));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|val| val.to_string_lossy().to_string()),
                )
            })
            .collect();
        std::env::remove_var("RUNRAIL_TEST_SECRET_KEY");

        assert!(
            !envs.iter().any(|(k, _)| k == "RUNRAIL_TEST_SECRET_KEY"),
            "fcg subprocess must clear ambient secrets"
        );
        for (k, _) in &envs {
            assert!(
                SAFE_ENV_ALLOWLIST.contains(&k.as_str()),
                "unexpected env key forwarded to fcg: {k}"
            );
        }
    }

    #[test]
    fn read_bounded_line_rejects_oversized_frame() {
        let oversized = vec![b'a'; 128];
        let mut reader = Cursor::new(oversized);
        let err = read_bounded_line(&mut reader, 64).unwrap_err();
        assert_eq!(err.code, "FCG_FRAME_TOO_LARGE");
    }

    #[test]
    fn read_bounded_line_reads_valid_json_line() {
        let mut reader = Cursor::new(b"{\"ok\":true}\n{\"next\":1}\n");
        let first = read_bounded_line(&mut reader, 1024).unwrap();
        let second = read_bounded_line(&mut reader, 1024).unwrap();
        assert_eq!(first, "{\"ok\":true}");
        assert_eq!(second, "{\"next\":1}");
    }

    #[test]
    fn worker_limit_and_idle_cleanup_with_installed_fcg() {
        let Some(bin) = resolve_fcg_binary() else { return };
        let dir = std::env::temp_dir().join(format!("runrail-graph-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pool = FcgPool::new(1, Duration::from_millis(100));
        let worker = pool.get_or_spawn(&dir, &bin).unwrap();
        assert!(worker.lock().unwrap().call_tool("fcg_status", json!({"json":true})).is_ok());
        assert_eq!(pool.get_or_spawn(&dir.join("other"), &bin).err().unwrap().code, "FCG_BUSY");
        drop(worker);
        let deadline = Instant::now() + Duration::from_secs(3);
        while !pool.inner.lock().unwrap().workers.is_empty() {
            assert!(Instant::now() < deadline, "idle worker was not stopped");
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn canonicalize_root_rejects_empty_and_missing_paths() {
        assert_eq!(
            FcgPool::canonicalize_root("   ").unwrap_err().code,
            "FCG_INVALID_ROOT"
        );
        assert_eq!(
            FcgPool::canonicalize_root("/nonexistent/runrail/fcg/path")
                .unwrap_err()
                .code,
            "FCG_INVALID_ROOT"
        );
    }
}
