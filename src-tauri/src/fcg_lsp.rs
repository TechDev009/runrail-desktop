use crate::error::{BridgeError, BridgeResult};
use crate::fcg::{read_bounded_line, resolve_fcg_binary, IDLE_TTL, MAX_FRAME_BYTES, MAX_WORKERS};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(unix)]
const SAFE_ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOROOT",
    "VIRTUAL_ENV",
    "FCG_LSP_TS_BIN",
    "FCG_LSP_RUST_BIN",
    "FCG_LSP_PYTHON_BIN",
    "FCG_LSP_GO_BIN",
    "FCG_LSP_CPP_BIN",
];

#[cfg(windows)]
const SAFE_ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "GOPATH",
    "GOROOT",
    "VIRTUAL_ENV",
    "FCG_LSP_TS_BIN",
    "FCG_LSP_RUST_BIN",
    "FCG_LSP_PYTHON_BIN",
    "FCG_LSP_GO_BIN",
    "FCG_LSP_CPP_BIN",
];

const INSTALL_HINT: &str = "brew install TechDev009/tap/fcg";

/// Constructs an `fcg lsp serve <root>` command with a scrubbed environment (`env_clear()` + allowlist).
pub fn build_fcg_lsp_command(bin: &Path, canonical_root: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.arg("lsp").arg("serve").arg(canonical_root);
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

struct FcgLspWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    last_used: Instant,
}

impl FcgLspWorker {
    fn spawn(bin: &Path, canonical_root: &Path) -> BridgeResult<Self> {
        let mut child = build_fcg_lsp_command(bin, canonical_root)
            .spawn()
            .map_err(|_| {
                BridgeError::new("FCG_LSP_SPAWN_FAILED", "could not start fcg lsp worker")
            })?;
        let stdin = child.stdin.take().ok_or_else(|| {
            BridgeError::new("FCG_LSP_SPAWN_FAILED", "missing fcg lsp stdin pipe")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            BridgeError::new("FCG_LSP_SPAWN_FAILED", "missing fcg lsp stdout pipe")
        })?;

        let mut worker = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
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
            "params": {}
        });
        let _ = self.send_and_read(&req, id)?;
        Ok(())
    }

    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        id
    }

    fn write_json(&mut self, value: &Value) -> BridgeResult<()> {
        let serialized = serde_json::to_string(value).map_err(|_| {
            BridgeError::new("FCG_LSP_ENCODE_ERROR", "could not encode fcg lsp request")
        })?;
        if serialized.len() > MAX_FRAME_BYTES {
            return Err(BridgeError::new(
                "FCG_FRAME_TOO_LARGE",
                "fcg lsp request exceeded maximum frame size",
            ));
        }
        self.stdin
            .write_all(serialized.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|_| {
                BridgeError::new(
                    "FCG_LSP_IO_ERROR",
                    "failed writing request to fcg lsp worker",
                )
            })
    }

    fn send_and_read(&mut self, value: &Value, expected_id: u64) -> BridgeResult<Value> {
        self.write_json(value)?;
        for _ in 0..32 {
            let line = read_bounded_line(&mut self.stdout, MAX_FRAME_BYTES)?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: Value = serde_json::from_str(trimmed).map_err(|_| {
                BridgeError::new(
                    "FCG_LSP_INVALID_JSON",
                    "fcg lsp worker returned invalid JSON",
                )
            })?;
            if parsed.get("id").and_then(Value::as_u64) == Some(expected_id) {
                self.last_used = Instant::now();
                if let Some(err) = parsed.get("error") {
                    let code = err
                        .pointer("/data/code")
                        .and_then(Value::as_str)
                        .unwrap_or("FCG_LSP_RPC_ERROR");
                    let message = err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("fcg lsp request failed");
                    return Err(BridgeError::new(code, message));
                }
                return Ok(parsed.get("result").cloned().unwrap_or(Value::Null));
            }
        }
        Err(BridgeError::new(
            "FCG_LSP_PROTOCOL_ERROR",
            "fcg lsp worker did not return a matching response",
        ))
    }

    fn call(&mut self, method: &str, params: Value) -> BridgeResult<Value> {
        let id = self.take_id();
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        self.send_and_read(&req, id)
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for FcgLspWorker {
    fn drop(&mut self) {
        let _ = self.write_json(&json!({
            "jsonrpc": "2.0",
            "id": self.take_id(),
            "method": "shutdown",
            "params": {}
        }));
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct PoolInner {
    workers: HashMap<PathBuf, Arc<Mutex<FcgLspWorker>>>,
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
                return true;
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

/// Supervised LRU pool of independent `fcg lsp serve` workers, one per canonical workspace root.
pub struct FcgLspPool {
    inner: Arc<Mutex<PoolInner>>,
}

impl Default for FcgLspPool {
    fn default() -> Self {
        Self::new(MAX_WORKERS, IDLE_TTL)
    }
}

impl FcgLspPool {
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
        let canonical = std::fs::canonicalize(trimmed)
            .map_err(|_| BridgeError::new("FCG_INVALID_ROOT", "workspace root does not exist"))?;
        if !canonical.is_dir() {
            return Err(BridgeError::new(
                "FCG_INVALID_ROOT",
                "workspace root is not a directory",
            ));
        }
        crate::approvals::check(&canonical)?;
        Ok(canonical)
    }

    fn get_or_spawn(
        &self,
        canonical_root: &Path,
        bin: &Path,
    ) -> BridgeResult<Arc<Mutex<FcgLspWorker>>> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| BridgeError::new("FCG_LSP_LOCK_POISONED", "fcg lsp pool unavailable"))?;
        inner.reap_idle();

        if let Some(existing) = inner.workers.get(canonical_root) {
            return Ok(Arc::clone(existing));
        }

        inner.evict_lru_if_full();
        if inner.workers.len() >= inner.max_workers {
            return Err(BridgeError::new(
                "FCG_LSP_BUSY",
                "All LSP workers are in use",
            ));
        }

        if !inner.reaping {
            let pool = Arc::downgrade(&self.inner);
            let mut delay = inner.idle_ttl;
            std::thread::Builder::new()
                .name("fcg-lsp-idle".into())
                .spawn(move || loop {
                    std::thread::sleep(delay);
                    let Some(pool) = pool.upgrade() else { break };
                    let Ok(mut state) = pool.lock() else { break };
                    state.reap_idle();
                    if state.workers.is_empty() {
                        state.reaping = false;
                        break;
                    }
                    delay = state
                        .workers
                        .values()
                        .filter_map(|w| w.try_lock().ok())
                        .map(|w| state.idle_ttl.saturating_sub(w.last_used.elapsed()))
                        .filter(|d| !d.is_zero())
                        .min()
                        .unwrap_or(state.idle_ttl);
                })
                .map_err(|_| {
                    BridgeError::new("FCG_LSP_SPAWN_FAILED", "Cannot schedule LSP cleanup")
                })?;
            inner.reaping = true;
        }

        let worker = Arc::new(Mutex::new(FcgLspWorker::spawn(bin, canonical_root)?));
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

    pub fn status(&self, root: &str) -> BridgeResult<Value> {
        let Some(bin) = resolve_fcg_binary() else {
            return Ok(json!({
                "available": false,
                "installHint": INSTALL_HINT,
                "activeServers": 0,
                "maxServers": MAX_WORKERS,
                "servers": []
            }));
        };
        let canonical_root = Self::canonicalize_root(root)?;
        let worker = self.get_or_spawn(&canonical_root, &bin)?;
        let mut guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LSP_LOCK_POISONED", "fcg lsp worker unavailable"))?;
        match guard.call("lsp/status", json!({})) {
            Ok(mut payload) => {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("available".to_string(), Value::Bool(true));
                }
                Ok(payload)
            }
            Err(err) => {
                drop(guard);
                self.evict(&canonical_root);
                Err(err)
            }
        }
    }

    pub fn call_method(&self, root: &str, method: &str, params: Value) -> BridgeResult<Value> {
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
            .map_err(|_| BridgeError::new("FCG_LSP_LOCK_POISONED", "fcg lsp worker unavailable"))?;
        match guard.call(method, params) {
            Ok(payload) => Ok(payload),
            Err(err) => {
                if matches!(
                    err.code.as_str(),
                    "FCG_CLOSED"
                        | "FCG_IO_ERROR"
                        | "FCG_LSP_IO_ERROR"
                        | "FCG_LSP_INVALID_JSON"
                        | "FCG_LSP_PROTOCOL_ERROR"
                ) {
                    drop(guard);
                    self.evict(&canonical_root);
                }
                Err(err)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_fcg_lsp_command_clears_ambient_secrets() {
        std::env::set_var("RUNRAIL_LSP_SECRET_TEST", "sk-secret-value-do-not-leak");
        let cmd = build_fcg_lsp_command(Path::new("/usr/local/bin/fcg"), Path::new("/tmp"));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|val| val.to_string_lossy().to_string()),
                )
            })
            .collect();
        std::env::remove_var("RUNRAIL_LSP_SECRET_TEST");

        assert!(
            !envs.iter().any(|(k, _)| k == "RUNRAIL_LSP_SECRET_TEST"),
            "fcg lsp subprocess must clear ambient secrets"
        );
        for (k, _) in &envs {
            assert!(
                SAFE_ENV_ALLOWLIST.contains(&k.as_str()),
                "unexpected env key forwarded to fcg lsp: {k}"
            );
        }
    }
}
