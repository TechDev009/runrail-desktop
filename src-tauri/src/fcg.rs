//! Supervised LRU pools, input validators, and scrubbed CLI builders for independent `fcg`
//! (`fcg mcp` and `fcg lsp serve`) workers, sharing one bounded, timed JSON-RPC pipe and one
//! generic `WorkerPool`.

use crate::error::{BridgeError, BridgeResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Hard cap on a single JSON-RPC line read from an `fcg` worker (4 MiB).
/// Mirrors `fcg`'s own bounded RPC frame limit (Security Gate S2).
pub const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Hard per-request read timeout so a wedged worker or language server cannot deadlock the pool.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// Grace period given to `fcg lsp serve` on `Drop` to shut down child language servers cleanly.
const SHUTDOWN_GRACE: Duration = Duration::from_millis(500);

/// Maximum concurrent persistent `fcg` workers across worktrees (LRU evicted).
pub const MAX_WORKERS: usize = 4;

/// Idle worker time-to-live before automatic shutdown (Performance Gate P5).
pub const IDLE_TTL: Duration = Duration::from_secs(300);

/// Maximum number of paths or spans accepted in a single renderer `fcg_outline` / `fcg_slice` call.
pub const MAX_BATCH_ITEMS: usize = 64;

/// Explicit allowlist of non-secret environment variables forwarded to `fcg` subprocesses.
/// All other ambient variables (API keys, tokens, relay secrets) are cleared (Security Gate S2/S4).
#[cfg(unix)]
const SAFE_ENV_ALLOWLIST: &[&str] = &["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR"];

#[cfg(windows)]
const SAFE_ENV_ALLOWLIST: &[&str] = &["PATH", "USERPROFILE", "SystemRoot", "TEMP", "TMP"];

#[cfg(unix)]
const LSP_SAFE_ENV_ALLOWLIST: &[&str] = &[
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
const LSP_SAFE_ENV_ALLOWLIST: &[&str] = &[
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

/// Validates a non-empty query or symbol string from the renderer.
pub fn validate_text(value: &str, field: &str, max_len: usize) -> BridgeResult<()> {
    let trimmed = value.trim();
    if trimmed.is_empty() || value.len() > max_len || value.chars().any(char::is_control) {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            format!("{field} is invalid"),
        ));
    }
    Ok(())
}

/// Validates an optional flag/option string (rejects control chars and leading `-`).
pub fn validate_optional_flag(value: Option<&str>, field: &str, max_len: usize) -> BridgeResult<()> {
    let Some(raw) = value else {
        return Ok(());
    };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || raw.len() > max_len
        || trimmed.starts_with('-')
        || raw.chars().any(char::is_control)
    {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            format!("{field} is invalid"),
        ));
    }
    Ok(())
}

/// Validates a symbol rename target (`newName`).
pub fn validate_new_name(name: &str) -> BridgeResult<()> {
    if name.is_empty()
        || name.len() > 256
        || name.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            "new_name is invalid",
        ));
    }
    Ok(())
}

pub(crate) fn is_sensitive_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    let lower = normalized.trim().to_ascii_lowercase();
    if lower.ends_with(".env.example")
        || lower.ends_with(".env.sample")
        || lower.ends_with(".env.template")
        || lower.ends_with(".env.dist")
    {
        return false;
    }
    let segments: Vec<&str> = lower.split('/').filter(|s| !s.is_empty()).collect();
    let Some(&file) = segments.last() else {
        return false;
    };
    if file == ".env"
        || file.starts_with(".env.")
        || matches!(
            file,
            ".npmrc"
                | ".netrc"
                | ".pypirc"
                | "vault.json"
                | "id_rsa"
                | "id_ed25519"
                | "id_ecdsa"
                | "id_dsa"
                | "credentials.json"
                | "secrets.json"
                | "secret.json"
        )
        || [".pem", ".key", ".p8", ".p12", ".pfx", ".jwk", ".kdbx", ".jks", ".keystore"]
            .iter()
            .any(|ext| file.ends_with(ext))
    {
        return true;
    }
    segments
        .iter()
        .any(|seg| matches!(*seg, ".ssh" | ".aws" | ".gnupg" | ".docker" | ".kube"))
}

/// Validates a workspace-relative file path before passing it to `fcg` or `fcg lsp serve`.
pub fn validate_relative_path(canonical_root: &Path, path: &str) -> BridgeResult<()> {
    if path.is_empty() || path.len() > 1024 || path.chars().any(char::is_control) {
        return Err(BridgeError::new("FCG_INVALID_PATH", "path is invalid"));
    }
    let rel = Path::new(path);
    if rel.is_absolute()
        || !rel
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(BridgeError::new(
            "FCG_INVALID_PATH",
            "path must stay within the workspace",
        ));
    }
    if is_sensitive_path(path) {
        return Err(BridgeError::new(
            "FCG_SENSITIVE_PATH",
            "access to sensitive path is blocked",
        ));
    }
    let joined = canonical_root.join(rel);
    if joined.exists() {
        let resolved = std::fs::canonicalize(&joined).map_err(|_| {
            BridgeError::new("FCG_INVALID_PATH", "path could not be resolved")
        })?;
        if !resolved.starts_with(canonical_root) {
            return Err(BridgeError::new(
                "FCG_INVALID_PATH",
                "path escapes the workspace via symlink",
            ));
        }
        if let Ok(rel_resolved) = resolved.strip_prefix(canonical_root) {
            if is_sensitive_path(&rel_resolved.to_string_lossy()) {
                return Err(BridgeError::new(
                    "FCG_SENSITIVE_PATH",
                    "access to sensitive path is blocked",
                ));
            }
        }
    }
    Ok(())
}

/// Validates a batch of workspace-relative paths (`fcg_outline`).
pub fn validate_paths(canonical_root: &Path, paths: &[String]) -> BridgeResult<()> {
    if paths.len() > MAX_BATCH_ITEMS {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            format!("at most {MAX_BATCH_ITEMS} paths allowed"),
        ));
    }
    for path in paths {
        validate_relative_path(canonical_root, path)?;
    }
    Ok(())
}

/// Validates a batch of `path:start-end` spans (`fcg_slice`).
pub fn validate_spans(canonical_root: &Path, spans: &[String]) -> BridgeResult<()> {
    if spans.is_empty() || spans.len() > MAX_BATCH_ITEMS {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            format!("between 1 and {MAX_BATCH_ITEMS} spans required"),
        ));
    }
    for span in spans {
        if span.is_empty() || span.len() > 1088 || span.chars().any(char::is_control) {
            return Err(BridgeError::new("FCG_INVALID_INPUT", "span is invalid"));
        }
        let file_part = span.split(':').next().unwrap_or("");
        validate_relative_path(canonical_root, file_part)?;
    }
    Ok(())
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
        if let Some(home) = crate::platform::home_dir() {
            standard.push(home.join(".local/bin/fcg"));
            standard.push(home.join(".cargo/bin/fcg"));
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

fn scrubbed_command(bin: &Path, allowlist: &[&str]) -> Command {
    let mut cmd = Command::new(bin);
    cmd.env_clear();
    for key in allowlist {
        if let Ok(value) = std::env::var(key) {
            cmd.env(key, value);
        }
    }
    cmd
}

/// Constructs an `fcg mcp` command with a scrubbed environment (`env_clear()` + safe allowlist).
pub fn build_fcg_command(bin: &Path, canonical_root: &Path) -> Command {
    let mut cmd = scrubbed_command(bin, SAFE_ENV_ALLOWLIST);
    cmd.arg("mcp")
        .arg(canonical_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

/// Constructs an `fcg lsp serve <root>` command with a scrubbed environment (`env_clear()` + allowlist).
pub fn build_fcg_lsp_command(bin: &Path, canonical_root: &Path) -> Command {
    let mut cmd = scrubbed_command(bin, LSP_SAFE_ENV_ALLOWLIST);
    // The trust grant belongs to one checkout and must not follow a project into sibling worktrees.
    if std::env::var_os("RUNRAIL_FCG_TRUSTED_ROOT")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .and_then(|path| std::fs::canonicalize(path).ok())
        .is_some_and(|path| path == canonical_root)
    {
        cmd.env("FCG_LSP_TRUST_WORKSPACE", "1");
    }
    cmd.arg("lsp")
        .arg("serve")
        .arg(canonical_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

/// Constructs an arbitrary `fcg` CLI command with a scrubbed environment (`env_clear()` + allowlist).
pub fn build_fcg_cli_command(bin: &Path, args: &[String]) -> Command {
    let mut cmd = scrubbed_command(bin, SAFE_ENV_ALLOWLIST);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd
}

/// Validates a 16-hex sibling worktree ID (`fcg overlap`).
pub fn validate_hex_id(value: &str, field: &str) -> BridgeResult<()> {
    let trimmed = value.trim();
    if trimmed.len() != 16 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(BridgeError::new(
            "FCG_INVALID_INPUT",
            format!("{field} must be a 16-character hex ID"),
        ));
    }
    Ok(())
}

/// Runs a bounded, scrubbed `fcg` CLI command and parses its JSON stdout.
pub fn run_fcg_cli_json(root: &str, args: Vec<String>) -> BridgeResult<Value> {
    let Some(bin) = resolve_fcg_binary() else {
        return Err(BridgeError::new(
            "FCG_NOT_INSTALLED",
            "fcg is not installed on PATH",
        ));
    };
    let canonical = WorkerPool::<FcgWorker>::canonicalize_root(root)?;
    let mut cmd = build_fcg_cli_command(&bin, &args);
    cmd.current_dir(&canonical);
    let mut child = cmd
        .spawn()
        .map_err(|_| BridgeError::new("FCG_SPAWN_FAILED", "could not start fcg command"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::with_capacity(8192);
        let mut truncated = false;
        if let Some(mut reader) = stdout {
            let mut tmp = [0u8; 8192];
            loop {
                match reader.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        let rem = MAX_FRAME_BYTES.saturating_sub(buf.len());
                        if rem > 0 {
                            buf.extend_from_slice(&tmp[..n.min(rem)]);
                        }
                        if n > rem {
                            truncated = true;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        (buf, truncated)
    });
    let err_handle = std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::with_capacity(1024);
        if let Some(r) = stderr {
            let _ = r.take(16 * 1024).read_to_end(&mut buf);
        }
        buf
    });
    let started = Instant::now();
    let mut poll = Duration::from_millis(5);
    let mut timed_out = false;
    let mut exit_status: Option<std::process::ExitStatus> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_status = Some(status);
                break;
            }
            Ok(None) => {
                if started.elapsed() >= REQUEST_TIMEOUT {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(poll);
                poll = (poll * 2).min(Duration::from_millis(25));
            }
            Err(_) => break,
        }
    }
    let err_bytes = err_handle.join().unwrap_or_default();
    let (out_bytes, truncated) = out_handle.join().unwrap_or((Vec::new(), false));
    if timed_out {
        return Err(BridgeError::new("FCG_TIMEOUT", "fcg command exceeded 15s timeout"));
    }
    if !exit_status.is_some_and(|s| s.success()) {
        let detail = String::from_utf8_lossy(&err_bytes).trim().chars().take(256).collect::<String>();
        let msg = if detail.is_empty() {
            "fcg command exited with an error".to_string()
        } else {
            format!("fcg command failed: {detail}")
        };
        return Err(BridgeError::new("FCG_CLI_FAILED", msg));
    }
    if truncated {
        return Err(BridgeError::new("FCG_FRAME_TOO_LARGE", "fcg output exceeded maximum frame size"));
    }
    let bounded = read_bounded_bytes(&out_bytes, MAX_FRAME_BYTES)?;
    serde_json::from_slice(&bounded)
        .map_err(|_| BridgeError::new("FCG_INVALID_JSON", "fcg command returned invalid JSON"))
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

#[derive(Clone, Copy)]
struct RpcErrorCodes {
    spawn_failed: &'static str,
    encode_error: &'static str,
    io_error: &'static str,
    invalid_json: &'static str,
    protocol_error: &'static str,
    timeout: &'static str,
    kind: &'static str,
}

const MCP_RPC_CODES: RpcErrorCodes = RpcErrorCodes {
    spawn_failed: "FCG_SPAWN_FAILED",
    encode_error: "FCG_ENCODE_ERROR",
    io_error: "FCG_IO_ERROR",
    invalid_json: "FCG_INVALID_JSON",
    protocol_error: "FCG_PROTOCOL_ERROR",
    timeout: "FCG_TIMEOUT",
    kind: "fcg",
};

const LSP_RPC_CODES: RpcErrorCodes = RpcErrorCodes {
    spawn_failed: "FCG_LSP_SPAWN_FAILED",
    encode_error: "FCG_LSP_ENCODE_ERROR",
    io_error: "FCG_LSP_IO_ERROR",
    invalid_json: "FCG_LSP_INVALID_JSON",
    protocol_error: "FCG_LSP_PROTOCOL_ERROR",
    timeout: "FCG_LSP_TIMEOUT",
    kind: "fcg lsp",
};

/// Shared newline-delimited JSON-RPC 2.0 transport over a child process's stdio pipes,
/// with a dedicated reader thread so every RPC enforces a hard wall-clock deadline.
struct JsonRpcPipe {
    workspace_events: Arc<Mutex<Option<tauri::ipc::Channel<()>>>>,
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Result<String, BridgeError>>,
    next_id: u64,
    last_used: Instant,
    timeout: Duration,
    codes: RpcErrorCodes,
}

impl JsonRpcPipe {
    fn spawn(mut cmd: Command, codes: RpcErrorCodes, timeout: Duration) -> BridgeResult<Self> {
        let mut child = cmd.spawn().map_err(|_| {
            BridgeError::new(codes.spawn_failed, format!("could not start {} worker", codes.kind))
        })?;
        let stdin = child.stdin.take().ok_or_else(|| {
            BridgeError::new(codes.spawn_failed, format!("missing {} stdin pipe", codes.kind))
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            BridgeError::new(codes.spawn_failed, format!("missing {} stdout pipe", codes.kind))
        })?;
        let workspace_events: Arc<Mutex<Option<tauri::ipc::Channel<()>>>> = Arc::default();
        let events = Arc::clone(&workspace_events);
        let (tx, rx) = mpsc::channel();
        std::thread::Builder::new()
            .name(format!("{}-reader", codes.kind.replace(' ', "-")))
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let result = read_bounded_line(&mut reader, MAX_FRAME_BYTES);
                    if let Ok(line) = &result {
                        if line.contains("\"lsp/") && serde_json::from_str::<Value>(line).is_ok_and(|msg| {
                            msg.get("id").is_none() && msg.get("method").and_then(Value::as_str).is_some_and(|m| m.starts_with("lsp/"))
                        }) {
                            if let Ok(guard) = events.lock() {
                                if let Some(channel) = guard.as_ref() {
                                    let _ = channel.send(());
                                }
                            }
                            continue;
                        }
                    }
                    let stop = result.is_err();
                    if tx.send(result).is_err() || stop {
                        break;
                    }
                }
            })
            .map_err(|_| {
                let _ = child.kill();
                let _ = child.wait();
                BridgeError::new(codes.spawn_failed, format!("could not start {} reader", codes.kind))
            })?;
        Ok(Self {
            child,
            stdin: Some(stdin),
            workspace_events,
            lines: rx,
            next_id: 1,
            last_used: Instant::now(),
            timeout,
            codes,
        })
    }

    fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.saturating_add(1);
        id
    }

    fn write_json(&mut self, value: &Value) -> BridgeResult<()> {
        let serialized = serde_json::to_string(value).map_err(|_| {
            BridgeError::new(self.codes.encode_error, format!("could not encode {} request", self.codes.kind))
        })?;
        if serialized.len() > MAX_FRAME_BYTES {
            return Err(BridgeError::new(
                "FCG_FRAME_TOO_LARGE",
                format!("{} request exceeded maximum frame size", self.codes.kind),
            ));
        }
        let stdin = self.stdin.as_mut().ok_or_else(|| {
            BridgeError::new(self.codes.io_error, format!("{} stdin pipe is closed", self.codes.kind))
        })?;
        stdin
            .write_all(serialized.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|_| {
                BridgeError::new(self.codes.io_error, format!("failed writing request to {} worker", self.codes.kind))
            })
    }

    /// Sends `value` and reads frames until the response matching `expected_id` arrives
    /// or `self.timeout` expires.
    fn send_and_read(&mut self, value: &Value, expected_id: u64) -> BridgeResult<Value> {
        self.write_json(value)?;
        let deadline = Instant::now() + self.timeout;
        for _ in 0..32 {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(BridgeError::new(
                    self.codes.timeout,
                    format!("{} worker timed out waiting for response", self.codes.kind),
                ));
            }
            let line = match self.lines.recv_timeout(remaining) {
                Ok(Ok(line)) => line,
                Ok(Err(err)) => return Err(err),
                Err(RecvTimeoutError::Timeout) => {
                    return Err(BridgeError::new(
                        self.codes.timeout,
                        format!("{} worker timed out waiting for response", self.codes.kind),
                    ));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(BridgeError::new(
                        "FCG_CLOSED",
                        format!("{} worker closed its connection", self.codes.kind),
                    ));
                }
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed: Value = serde_json::from_str(trimmed).map_err(|_| {
                BridgeError::new(self.codes.invalid_json, format!("{} worker returned invalid JSON", self.codes.kind))
            })?;
            if parsed.get("id").and_then(Value::as_u64) == Some(expected_id) {
                self.last_used = Instant::now();
                return Ok(parsed);
            }
        }
        Err(BridgeError::new(
            self.codes.protocol_error,
            format!("{} worker did not return a matching response", self.codes.kind),
        ))
    }

    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn close_stdin(&mut self) {
        self.stdin.take();
    }

    fn wait_for_exit(&mut self, grace: Duration) -> bool {
        let deadline = Instant::now() + grace;
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return true,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        return false;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(_) => return true,
            }
        }
    }

    fn kill_and_wait(&mut self) {
        self.close_stdin();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

trait ManagedWorker: Send + 'static {
    const THREAD_NAME: &'static str;
    const LOCK_ERROR: &'static str;
    const LOCK_MESSAGE: &'static str;
    const BUSY_ERROR: &'static str;
    const BUSY_MESSAGE: &'static str;
    const SPAWN_ERROR: &'static str;
    const REAPER_MESSAGE: &'static str;

    fn spawn(bin: &Path, canonical_root: &Path) -> BridgeResult<Self>
    where
        Self: Sized;
    fn is_alive(&mut self) -> bool;
    fn last_used(&self) -> Instant;
}

struct PoolInner<W> {
    workers: HashMap<PathBuf, Arc<Mutex<W>>>,
    max_workers: usize,
    idle_ttl: Duration,
    reaping: bool,
}

impl<W: ManagedWorker> PoolInner<W> {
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
            guard.is_alive() && now.duration_since(guard.last_used()) < ttl
        });
    }

    fn evict_lru_if_full(&mut self) {
        while self.workers.len() >= self.max_workers {
            let oldest_key = self
                .workers
                .iter()
                .filter(|(_, v)| Arc::strong_count(v) == 1)
                .filter_map(|(k, v)| v.try_lock().ok().map(|g| (k.clone(), g.last_used())))
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k);
            let Some(key) = oldest_key else {
                break;
            };
            self.workers.remove(&key);
        }
    }
}

/// Generic supervised LRU pool with idle reaper thread shared by `FcgPool` and `FcgLspPool`.
struct WorkerPool<W: ManagedWorker> {
    inner: Arc<Mutex<PoolInner<W>>>,
}

impl<W: ManagedWorker> WorkerPool<W> {
    fn new(max_workers: usize, idle_ttl: Duration) -> Self {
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
        crate::workspace::approvals::check(&canonical)?;
        Ok(canonical)
    }

    fn get_or_spawn(&self, canonical_root: &Path, bin: &Path) -> BridgeResult<Arc<Mutex<W>>> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| BridgeError::new(W::LOCK_ERROR, W::LOCK_MESSAGE))?;
        inner.reap_idle();

        if let Some(existing) = inner.workers.get(canonical_root) {
            return Ok(Arc::clone(existing));
        }

        inner.evict_lru_if_full();
        if inner.workers.len() >= inner.max_workers {
            return Err(BridgeError::new(W::BUSY_ERROR, W::BUSY_MESSAGE));
        }

        if !inner.reaping {
            let pool = Arc::downgrade(&self.inner);
            let mut delay = inner.idle_ttl;
            std::thread::Builder::new()
                .name(W::THREAD_NAME.into())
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
                        .map(|w| state.idle_ttl.saturating_sub(w.last_used().elapsed()))
                        .filter(|d| !d.is_zero())
                        .min()
                        .unwrap_or(state.idle_ttl);
                })
                .map_err(|_| BridgeError::new(W::SPAWN_ERROR, W::REAPER_MESSAGE))?;
            inner.reaping = true;
        }

        let worker = Arc::new(Mutex::new(W::spawn(bin, canonical_root)?));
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

    fn shutdown_all(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.workers.clear();
        }
    }
}

struct FcgWorker {
    pipe: JsonRpcPipe,
    server_version: Option<String>,
}

impl FcgWorker {
    fn initialize(&mut self) -> BridgeResult<()> {
        let id = self.pipe.take_id();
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
        let resp = self.send_checked(&req, id)?;
        self.server_version = resp
            .pointer("/result/serverInfo/version")
            .and_then(Value::as_str)
            .map(str::to_string);

        self.pipe.write_json(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
    }

    fn send_checked(&mut self, value: &Value, expected_id: u64) -> BridgeResult<Value> {
        let parsed = self.pipe.send_and_read(value, expected_id)?;
        if parsed.get("error").is_some() {
            return Err(BridgeError::new(
                "FCG_RPC_ERROR",
                "fcg tool call returned an error",
            ));
        }
        Ok(parsed)
    }

    fn call_tool(&mut self, tool: &str, arguments: Value) -> BridgeResult<Value> {
        let id = self.pipe.take_id();
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": tool,
                "arguments": arguments
            }
        });
        let resp = self.send_checked(&req, id)?;
        let text = resp
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                BridgeError::new("FCG_EMPTY_RESULT", "fcg tool call returned no content")
            })?;
        serde_json::from_str(text).map_err(|_| {
            BridgeError::new("FCG_INVALID_JSON", "fcg tool output was not valid JSON")
        })
    }
}

impl ManagedWorker for FcgWorker {
    const THREAD_NAME: &'static str = "fcg-idle";
    const LOCK_ERROR: &'static str = "FCG_LOCK_POISONED";
    const LOCK_MESSAGE: &'static str = "fcg pool unavailable";
    const BUSY_ERROR: &'static str = "FCG_BUSY";
    const BUSY_MESSAGE: &'static str = "All graph workers are in use";
    const SPAWN_ERROR: &'static str = "FCG_SPAWN_FAILED";
    const REAPER_MESSAGE: &'static str = "Cannot schedule graph cleanup";

    fn spawn(bin: &Path, canonical_root: &Path) -> BridgeResult<Self> {
        let pipe = JsonRpcPipe::spawn(
            build_fcg_command(bin, canonical_root),
            MCP_RPC_CODES,
            REQUEST_TIMEOUT,
        )?;
        let mut worker = Self {
            pipe,
            server_version: None,
        };
        worker.initialize()?;
        Ok(worker)
    }

    fn is_alive(&mut self) -> bool {
        self.pipe.is_alive()
    }

    fn last_used(&self) -> Instant {
        self.pipe.last_used
    }
}

impl Drop for FcgWorker {
    fn drop(&mut self) {
        self.pipe.close_stdin();
        if !self.pipe.wait_for_exit(Duration::from_millis(150)) {
            self.pipe.kill_and_wait();
        }
    }
}

/// Supervised LRU pool of independent `fcg mcp` workers, one per canonical worktree root.
pub struct FcgPool {
    pool: WorkerPool<FcgWorker>,
}

impl Default for FcgPool {
    fn default() -> Self {
        Self::new(MAX_WORKERS, IDLE_TTL)
    }
}

impl FcgPool {
    pub fn new(max_workers: usize, idle_ttl: Duration) -> Self {
        Self {
            pool: WorkerPool::new(max_workers, idle_ttl),
        }
    }

    pub fn shutdown_all(&self) {
        self.pool.shutdown_all();
    }

    pub fn canonical_root(root: &str) -> BridgeResult<PathBuf> {
        WorkerPool::<FcgWorker>::canonicalize_root(root)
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
        let canonical_root = WorkerPool::<FcgWorker>::canonicalize_root(root)?;
        let worker = self.pool.get_or_spawn(&canonical_root, &bin)?;
        let guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LOCK_POISONED", "fcg worker unavailable"))?;
        let version = guard.server_version.clone();
        drop(guard);
        // fcg 0.9 dropped the MCP status tool. A failed read must not report fcg as missing.
        let status = run_fcg_cli_json(root, vec!["status".into(), "--json".into()]).ok();
        Ok(FcgStatusResponse {
            available: true,
            version,
            install_hint: None,
            freshness: None,
            status,
        })
    }

    /// Through the CLI: fcg 0.9 dropped the MCP outline tool.
    pub fn outline(
        &self,
        root: &str,
        paths: &[String],
        depth: Option<u8>,
        max_tokens: Option<u32>,
    ) -> BridgeResult<Value> {
        let mut args = vec!["outline".to_string(), "--json".to_string()];
        if let Some(depth) = depth {
            args.push(format!("--depth={}", depth.clamp(1, 2)));
        }
        if let Some(max) = max_tokens {
            args.push(format!("--max-tokens={}", max.min(4000)));
        }
        args.push("--".into());
        args.extend_from_slice(paths);
        Ok(json!({ "entries": run_fcg_cli_json(root, args)? }))
    }

    pub fn call_tool(&self, root: &str, tool: &str, arguments: Value) -> BridgeResult<Value> {
        let Some(bin) = resolve_fcg_binary() else {
            return Err(BridgeError::new(
                "FCG_NOT_INSTALLED",
                "fcg is not installed on PATH",
            ));
        };
        let canonical_root = WorkerPool::<FcgWorker>::canonicalize_root(root)?;
        let worker = self.pool.get_or_spawn(&canonical_root, &bin)?;
        let mut guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LOCK_POISONED", "fcg worker unavailable"))?;
        match guard.call_tool(tool, arguments) {
            Ok(payload) => Ok(payload),
            Err(err) => {
                drop(guard);
                self.pool.evict(&canonical_root);
                Err(err)
            }
        }
    }
}

struct FcgLspWorker {
    pipe: JsonRpcPipe,
}

impl FcgLspWorker {
    fn call(&mut self, method: &str, params: Value) -> BridgeResult<Value> {
        let id = self.pipe.take_id();
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let parsed = self.pipe.send_and_read(&req, id)?;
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
        Ok(parsed.get("result").cloned().unwrap_or(Value::Null))
    }
}

impl ManagedWorker for FcgLspWorker {
    const THREAD_NAME: &'static str = "fcg-lsp-idle";
    const LOCK_ERROR: &'static str = "FCG_LSP_LOCK_POISONED";
    const LOCK_MESSAGE: &'static str = "fcg lsp pool unavailable";
    const BUSY_ERROR: &'static str = "FCG_LSP_BUSY";
    const BUSY_MESSAGE: &'static str = "All LSP workers are in use";
    const SPAWN_ERROR: &'static str = "FCG_LSP_SPAWN_FAILED";
    const REAPER_MESSAGE: &'static str = "Cannot schedule LSP cleanup";

    fn spawn(bin: &Path, canonical_root: &Path) -> BridgeResult<Self> {
        let pipe = JsonRpcPipe::spawn(
            build_fcg_lsp_command(bin, canonical_root),
            LSP_RPC_CODES,
            REQUEST_TIMEOUT,
        )?;
        let mut worker = Self { pipe };
        let _ = worker.call("initialize", json!({}))?;
        Ok(worker)
    }

    fn is_alive(&mut self) -> bool {
        self.pipe.is_alive()
    }

    fn last_used(&self) -> Instant {
        self.pipe.last_used
    }
}

impl Drop for FcgLspWorker {
    fn drop(&mut self) {
        let id = self.pipe.take_id();
        let _ = self.pipe.write_json(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "shutdown",
            "params": {}
        }));
        self.pipe.close_stdin();
        if !self.pipe.wait_for_exit(SHUTDOWN_GRACE) {
            self.pipe.kill_and_wait();
        }
    }
}

/// Supervised LRU pool of independent `fcg lsp serve` workers, one per canonical workspace root.
pub struct FcgLspPool {
    pool: WorkerPool<FcgLspWorker>,
}

impl Default for FcgLspPool {
    fn default() -> Self {
        Self::new(MAX_WORKERS, IDLE_TTL)
    }
}

impl FcgLspPool {
    pub fn new(max_workers: usize, idle_ttl: Duration) -> Self {
        Self {
            pool: WorkerPool::new(max_workers, idle_ttl),
        }
    }

    pub fn shutdown_all(&self) {
        self.pool.shutdown_all();
    }

    pub fn canonical_root(root: &str) -> BridgeResult<PathBuf> {
        WorkerPool::<FcgLspWorker>::canonicalize_root(root)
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
        let canonical_root = WorkerPool::<FcgLspWorker>::canonicalize_root(root)?;
        let worker = self.pool.get_or_spawn(&canonical_root, &bin)?;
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
                self.pool.evict(&canonical_root);
                Err(err)
            }
        }
    }

    pub fn call_method(&self, root: &str, method: &str, params: Value) -> BridgeResult<Value> {
        self.request(root, method, params, None)
    }

    pub fn workspace(&self, root: &str, mut input: Value, channel: Option<tauri::ipc::Channel<()>>) -> BridgeResult<Value> {
        let method = match input.get("action").and_then(Value::as_str) {
            Some("open") => "lsp/workspaceOpen",
            Some("read") => "lsp/workspaceDiagnostics",
            Some("close") => "lsp/workspaceClose",
            Some("refresh") => "lsp/filesChanged",
            Some("didOpen") => "lsp/didOpen",
            Some("didChange") => "lsp/didChange",
            Some("didSave") => "lsp/didSave",
            Some("didClose") => "lsp/didClose",
            _ => return Err(BridgeError::new("FCG_INVALID_INPUT", "Invalid workspace action")),
        };
        if method.starts_with("lsp/did") {
            validate_relative_path(&Self::canonical_root(root)?, input["path"].as_str().unwrap_or(""))?;
        }
        if method == "lsp/workspaceOpen" {
            input = json!({"notifications": channel.is_some(), "keepAlive": true});
        }
        self.request(root, method, input, channel)
    }

    fn request(&self, root: &str, method: &str, params: Value, events: Option<tauri::ipc::Channel<()>>) -> BridgeResult<Value> {
        let Some(bin) = resolve_fcg_binary() else {
            return Err(BridgeError::new(
                "FCG_NOT_INSTALLED",
                "fcg is not installed on PATH",
            ));
        };
        let canonical_root = WorkerPool::<FcgLspWorker>::canonicalize_root(root)?;
        let worker = self.pool.get_or_spawn(&canonical_root, &bin)?;
        let mut guard = worker
            .lock()
            .map_err(|_| BridgeError::new("FCG_LSP_LOCK_POISONED", "fcg lsp worker unavailable"))?;
        if method == "lsp/workspaceOpen" || method == "lsp/workspaceClose" {
            *guard.pipe.workspace_events.lock().map_err(|_| BridgeError::new("FCG_LSP_LOCK_POISONED", "workspace stream unavailable"))? = events;
        }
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
                        | "FCG_LSP_TIMEOUT"
                ) {
                    drop(guard);
                    self.pool.evict(&canonical_root);
                }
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
        #[allow(unsafe_code)]
        unsafe {
            std::env::set_var("RUNRAIL_TEST_SECRET_KEY", "sk-super-secret-do-not-leak");
        }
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
        #[allow(unsafe_code)]
        unsafe {
            std::env::remove_var("RUNRAIL_TEST_SECRET_KEY");
        }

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
    fn build_fcg_lsp_command_clears_ambient_secrets() {
        #[allow(unsafe_code)]
        unsafe {
            std::env::set_var("RUNRAIL_LSP_SECRET_TEST", "sk-secret-value-do-not-leak");
        }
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
        #[allow(unsafe_code)]
        unsafe {
            std::env::remove_var("RUNRAIL_LSP_SECRET_TEST");
        }

        assert!(
            !envs.iter().any(|(k, _)| k == "RUNRAIL_LSP_SECRET_TEST"),
            "fcg lsp subprocess must clear ambient secrets"
        );
        for (k, _) in &envs {
            assert!(
                LSP_SAFE_ENV_ALLOWLIST.contains(&k.as_str()),
                "unexpected env key forwarded to fcg lsp: {k}"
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
    fn status_and_outline_answer_with_installed_fcg() {
        if resolve_fcg_binary().is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("runrail-fcg-status-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.ts"), "export function greet() {}\n").unwrap();
        let root = dir.to_string_lossy().into_owned();
        let pool = FcgPool::default();

        let status = pool.status(&root).unwrap();
        assert!(status.available && status.status.is_some());
        let outline = pool.outline(&root, &["a.ts".into()], Some(2), Some(1200)).unwrap();
        assert_eq!(outline["entries"][0]["kind"], "fn");

        drop(pool);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn worker_limit_and_idle_cleanup_with_installed_fcg() {
        let Some(bin) = resolve_fcg_binary() else { return };
        let dir = std::env::temp_dir().join(format!("runrail-graph-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pool = FcgPool::new(1, Duration::from_millis(100));
        let worker = pool.pool.get_or_spawn(&dir, &bin).unwrap();
        assert!(
            worker
                .lock()
                .unwrap()
                .call_tool("fcg_find", json!({"query":"runrail","json":true}))
                .is_ok()
        );
        assert_eq!(pool.pool.get_or_spawn(&dir.join("other"), &bin).err().unwrap().code, "FCG_BUSY");
        drop(worker);
        let deadline = Instant::now() + Duration::from_secs(3);
        while !pool.pool.inner.lock().unwrap().workers.is_empty() {
            assert!(Instant::now() < deadline, "idle worker was not stopped");
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn canonicalize_root_rejects_empty_and_missing_paths() {
        assert_eq!(
            WorkerPool::<FcgWorker>::canonicalize_root("   ").unwrap_err().code,
            "FCG_INVALID_ROOT"
        );
        assert_eq!(
            WorkerPool::<FcgWorker>::canonicalize_root("/nonexistent/runrail/fcg/path")
                .unwrap_err()
                .code,
            "FCG_INVALID_ROOT"
        );
    }

    #[test]
    fn input_validators_block_traversal_sensitive_and_oversized_batches() {
        let root = std::env::temp_dir();
        assert_eq!(validate_relative_path(&root, "../etc/passwd").unwrap_err().code, "FCG_INVALID_PATH");
        assert_eq!(validate_relative_path(&root, "/etc/passwd").unwrap_err().code, "FCG_INVALID_PATH");
        assert_eq!(validate_relative_path(&root, ".env").unwrap_err().code, "FCG_SENSITIVE_PATH");
        assert_eq!(validate_relative_path(&root, ".ssh/id_rsa").unwrap_err().code, "FCG_SENSITIVE_PATH");
        assert!(validate_relative_path(&root, ".env.example").is_ok());
        assert!(validate_relative_path(&root, "src/lib.rs").is_ok());
        assert_eq!(validate_new_name("bad\nname").unwrap_err().code, "FCG_INVALID_INPUT");
        assert_eq!(validate_optional_flag(Some("--inject"), "kind", 64).unwrap_err().code, "FCG_INVALID_INPUT");
        let too_many: Vec<String> = (0..=MAX_BATCH_ITEMS).map(|i| format!("src/f{i}.rs")).collect();
        assert_eq!(validate_paths(&root, &too_many).unwrap_err().code, "FCG_INVALID_INPUT");
    }

    #[cfg(unix)]
    #[test]
    fn json_rpc_pipe_enforces_read_timeout() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "sleep 5"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut pipe = JsonRpcPipe::spawn(cmd, LSP_RPC_CODES, Duration::from_millis(80)).unwrap();
        let id = pipe.take_id();
        let err = pipe
            .send_and_read(&json!({"jsonrpc": "2.0", "id": id, "method": "lsp/status", "params": {}}), id)
            .unwrap_err();
        assert_eq!(err.code, "FCG_LSP_TIMEOUT");
        pipe.kill_and_wait();
    }
}
