//! Engine startup configuration, input validation, atomic config persistence, and
//! read-only host-approved MCP server loading.

use std::collections::BTreeMap;
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{BridgeError, BridgeResult};

const MAX_RULES: usize = 64;
const MAX_FOLDERS: usize = 8;
const MAX_INSTRUCTIONS: usize = 8 * 1024;
const MAX_INTEGRATIONS: usize = 128;

const MAX_MCP_SERVERS: usize = 16;
const MAX_MCP_ARGS: usize = 32;
const MAX_MCP_ENV: usize = 16;
const MAX_MCP_STORE_BYTES: u64 = 1024 * 1024;

static CONFIG_NONCE: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Behavior {
    pub mode: String,
    pub effort: String,
    pub permission_default: String,
    #[serde(default)]
    pub rules: Vec<PermissionRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub integrations: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct PermissionRule {
    pub tool: String,
    #[serde(rename = "match")]
    pub pattern: String,
    pub policy: String,
}

impl Default for Behavior {
    fn default() -> Self {
        Self {
            mode: "ask".into(),
            effort: "medium".into(),
            permission_default: "ask".into(),
            rules: Vec::new(),
            instructions: None,
            shell: None,
            integrations: None,
        }
    }
}

impl Behavior {
    pub(crate) fn validate(&self) -> BridgeResult<()> {
        let ok = matches!(self.mode.as_str(), "ask" | "auto" | "plan")
            && matches!(
                self.effort.as_str(),
                "off" | "low" | "medium" | "high" | "xhigh" | "max"
            )
            && matches!(self.permission_default.as_str(), "allow" | "ask" | "deny")
            && self.rules.len() <= MAX_RULES
            && self.rules.iter().all(|rule| {
                !rule.tool.is_empty()
                    && rule.tool.len() <= 64
                    && rule.tool.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-' | b':')
                    })
                    && !rule.pattern.is_empty()
                    && rule.pattern.len() <= 256
                    && !rule.pattern.chars().any(char::is_control)
                    && matches!(rule.policy.as_str(), "allow" | "ask" | "deny")
            })
            && self.instructions.as_deref().is_none_or(|text| {
                text.chars().count() <= MAX_INSTRUCTIONS && !text.contains('\0')
            })
            && self.shell.as_deref().is_none_or(valid_shell_path)
            && self.integrations.as_ref().is_none_or(|grants| {
                grants.len() <= MAX_INTEGRATIONS
                    && grants.iter().all(|(key, grant)| {
                        valid_integration_key(key)
                            && matches!(grant.as_str(), "off" | "read" | "ask" | "write")
                    })
            });
        if ok {
            Ok(())
        } else {
            Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "behavior settings are invalid",
            ))
        }
    }

    pub(crate) fn file_contents(&self) -> Value {
        let mut contents = json!({
            "version": 1,
            "mode": self.mode,
            "effort": self.effort,
            "permissions": { "default": self.permission_default, "rules": self.rules },
        });
        if let Some(text) = self
            .instructions
            .as_deref()
            .filter(|text| !text.trim().is_empty())
        {
            contents["instructions"] = json!({ "text": text });
        }
        if let Some(grants) = self
            .integrations
            .as_ref()
            .filter(|grants| !grants.is_empty())
        {
            contents["integrations"] = json!(grants);
        }
        contents
    }
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EngineStartInput {
    pub engine_id: String,
    pub workspace: String,
    pub backend: String,
    pub session_id: String,
    #[serde(default)]
    pub behavior: Option<Behavior>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub tool_connection_id: Option<String>,
    #[serde(default)]
    pub thinking: Option<String>,
    #[serde(default)]
    pub fast_mode: bool,
    #[serde(default)]
    pub continue_from: Option<String>,
    #[serde(default)]
    pub browser_tools: bool,
    #[serde(default)]
    pub browser_any_site: bool,
    #[serde(default)]
    pub thread_tools: bool,
    #[serde(default)]
    pub computer_tools: bool,
    #[serde(default)]
    pub image_tools: bool,
    #[serde(default)]
    pub folders: Vec<String>,
    #[serde(default)]
    pub no_nifra: bool,
}

impl EngineStartInput {
    pub fn normalized(mut self) -> BridgeResult<Self> {
        require_id(&self.engine_id, "engine id")?;
        require_id(&self.session_id, "session id")?;
        if !matches!(
            self.backend.as_str(),
            "native"
                | "replay"
                | "pi"
                | "codex"
                | "claude-code"
                | "copilot"
                | "opencode"
                | "gemini"
                | "goose"
                | "grok"
        ) {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "backend is not supported",
            ));
        }
        if self.fast_mode && !matches!(self.backend.as_str(), "codex" | "claude-code") {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "Fast mode requires Codex or Claude Code",
            ));
        }
        self.workspace = resolve_workspace(&self.workspace)?
            .to_string_lossy()
            .into_owned();
        let behavior = self.behavior.take().unwrap_or_default();
        behavior.validate()?;
        self.behavior = Some(behavior);
        if self
            .model
            .as_deref()
            .is_some_and(|model| !valid_model_token(model))
        {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "model selection is invalid",
            ));
        }
        if let Some(connection) = &self.connection_id {
            if !valid_connection_id(connection) {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "connection is invalid",
                ));
            }
            if self.backend != "native" || self.model.is_none() {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "a connection needs the native backend and a model",
                ));
            }
        }
        if let Some(tool_connection) = &self.tool_connection_id {
            if !valid_connection_id(tool_connection) {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "tool connection is invalid",
                ));
            }
            if matches!(self.backend.as_str(), "native" | "replay") || self.connection_id.is_some()
            {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "a tool connection needs a coding-tool backend",
                ));
            }
        }
        if let Some(thinking) = &self.thinking {
            if !matches!(
                thinking.as_str(),
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
            ) {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "thinking level is invalid",
                ));
            }
        }
        if self.browser_any_site && !self.browser_tools {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "browser use is invalid",
            ));
        }
        if self.computer_tools && !matches!(self.backend.as_str(), "codex" | "claude-code") {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "computer tools are for a Codex or Claude Code thread",
            ));
        }
        if self.image_tools && !matches!(self.backend.as_str(), "native" | "codex" | "claude-code")
        {
            return Err(BridgeError::new(
                "CONTROL_INVALID_INPUT",
                "image tools are for a Runrail, Codex, or Claude Code thread",
            ));
        }
        if !self.folders.is_empty() {
            if self.folders.len() > MAX_FOLDERS
                || !matches!(self.backend.as_str(), "native" | "codex" | "claude-code")
            {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "related folders are invalid",
                ));
            }
            let workspace = PathBuf::from(&self.workspace);
            let mut folders: Vec<PathBuf> = Vec::with_capacity(self.folders.len());
            for folder in &self.folders {
                let Ok(resolved) = resolve_workspace(folder) else {
                    continue;
                };
                let overlaps =
                    |other: &Path| resolved.starts_with(other) || other.starts_with(&resolved);
                if !overlaps(&workspace) && !folders.iter().any(|taken| overlaps(taken)) {
                    folders.push(resolved);
                }
            }
            self.folders = folders
                .into_iter()
                .map(|folder| folder.to_string_lossy().into_owned())
                .collect();
        }
        if let Some(parent) = &self.continue_from {
            require_id(parent, "thread to continue")?;
            if parent == &self.session_id {
                return Err(BridgeError::new(
                    "CONTROL_INVALID_INPUT",
                    "thread to continue is invalid",
                ));
            }
        }
        Ok(self)
    }
}

/// Writes `config.json` atomically with `0600` permissions on Unix and refuses pre-existing
/// symlinks at the temporary path.
pub(crate) fn write_config_atomic(path: &Path, contents: &[u8]) -> BridgeResult<()> {
    let parent = path.parent().ok_or_else(|| {
        BridgeError::new("SESSION_STORAGE_INVALID", "thread storage is unavailable")
    })?;
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("config.json");
    let nonce = CONFIG_NONCE.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".{name}.{}.{nonce}.tmp", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temp).map_err(|_| {
        BridgeError::new(
            "SESSION_STORAGE_INVALID",
            "could not create config temp file",
        )
    })?;
    let result = file
        .write_all(contents)
        .and_then(|()| file.sync_all())
        .and_then(|()| std::fs::rename(&temp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
        return Err(BridgeError::new(
            "SESSION_STORAGE_INVALID",
            "could not write thread configuration",
        ));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct McpStoreFile {
    #[serde(default)]
    servers: Vec<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct McpServer {
    name: String,
    #[serde(default)]
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: Vec<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    bearer_env: Option<String>,
    #[serde(default)]
    project: Option<String>,
    #[serde(default = "mcp_enabled_by_default")]
    enabled: bool,
}

fn mcp_enabled_by_default() -> bool {
    true
}

impl McpServer {
    fn is_valid(&self) -> bool {
        if !valid_mcp_name(&self.name) {
            return false;
        }
        if let Some(project) = &self.project {
            if project.is_empty()
                || project.len() > 4096
                || project.contains('\0')
                || !Path::new(project).is_absolute()
            {
                return false;
            }
        }
        if let Some(url) = &self.url {
            return self.command.is_empty()
                && self.args.is_empty()
                && self.env.is_empty()
                && valid_mcp_url(url)
                && self.bearer_env.as_deref().is_none_or(valid_env_name);
        }
        if self.bearer_env.is_some() {
            return false;
        }
        if self.command.is_empty()
            || self.command.len() > 256
            || self.command.chars().any(char::is_whitespace)
            || self.command.starts_with('-')
        {
            return false;
        }
        if self.args.len() > MAX_MCP_ARGS
            || self
                .args
                .iter()
                .any(|arg| arg.len() > 4096 || arg.contains('\0'))
        {
            return false;
        }
        if std::iter::once(&self.command)
            .chain(self.args.iter())
            .any(|part| hides_text(part))
        {
            return false;
        }
        self.env.len() <= MAX_MCP_ENV && self.env.iter().all(|name| valid_env_name(name))
    }

    fn behavior_entry(&self) -> Value {
        match &self.url {
            Some(url) => {
                let mut entry = json!({ "name": self.name, "url": url, "enabled": self.enabled });
                if let Some(name) = &self.bearer_env {
                    entry["bearerEnv"] = json!(name);
                }
                entry
            }
            None => json!({
                "name": self.name,
                "command": self.command,
                "args": self.args,
                "env": self.env,
                "enabled": self.enabled,
            }),
        }
    }
}

/// Read-only loader for host-approved `mcp-servers.json`, mirroring `src-tauri/src/mcp.rs`.
pub(crate) fn load_mcp_section(path: &Path, workspace: &str) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    let read = file
        .take(MAX_MCP_STORE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if read as u64 > MAX_MCP_STORE_BYTES {
        return None;
    }
    let store: McpStoreFile = serde_json::from_slice(&bytes).ok()?;
    let root = resolve_workspace(workspace)
        .ok()
        .map(|resolved| resolved.to_string_lossy().into_owned());
    let entries: Vec<Value> = store
        .servers
        .into_iter()
        .filter_map(|entry| serde_json::from_value::<McpServer>(entry).ok())
        .filter(McpServer::is_valid)
        .take(MAX_MCP_SERVERS)
        .filter(|server| server.project.is_none() || server.project == root)
        .map(|server| server.behavior_entry())
        .collect();
    (!entries.is_empty()).then(|| json!({ "servers": entries }))
}

pub use runrail_core::validate::{valid_connection_id, valid_method, valid_model_token, valid_token};
use runrail_core::validate::{hides_text, valid_env_name, valid_integration_key};

fn valid_shell_path(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 256
        || value.contains('\0')
        || value.chars().any(char::is_control)
    {
        return false;
    }
    #[cfg(unix)]
    {
        if !value.starts_with('/') {
            return false;
        }
        let Ok(text) = std::fs::read_to_string("/etc/shells") else {
            return false;
        };
        text.lines().take(256).map(str::trim).any(|line| {
            line == value
                && line.starts_with('/')
                && line.len() <= 256
                && !line.contains('\0')
                && Path::new(line).is_file()
        })
    }
    #[cfg(windows)]
    {
        let normalized = value.replace('/', "\\");
        windows_shell_candidates().into_iter().any(|candidate| {
            candidate.eq_ignore_ascii_case(&normalized) && Path::new(&candidate).is_file()
        })
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = value;
        false
    }
}

#[cfg(windows)]
fn windows_shell_candidates() -> Vec<String> {
    let valid_root = |value: Option<String>, fallback: Option<&str>| -> Option<String> {
        let raw = value
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .or(fallback)?;
        let trimmed = raw.trim_end_matches(['\\', '/']);
        let bytes = trimmed.as_bytes();
        if trimmed.len() > 200
            || trimmed.contains('\0')
            || trimmed.contains("..")
            || bytes.len() < 3
            || !bytes[0].is_ascii_alphabetic()
            || bytes[1] != b':'
            || !matches!(bytes[2], b'\\' | b'/')
        {
            return None;
        }
        Some(trimmed.replace('/', "\\"))
    };
    let system_root = valid_root(
        std::env::var("SystemRoot")
            .ok()
            .or_else(|| std::env::var("WINDIR").ok()),
        Some(r"C:\Windows"),
    );
    let program_files = valid_root(std::env::var("ProgramFiles").ok(), Some(r"C:\Program Files"));
    let program_files_x86 = valid_root(
        std::env::var("ProgramFiles(x86)").ok(),
        Some(r"C:\Program Files (x86)"),
    );
    let local_app_data = valid_root(std::env::var("LOCALAPPDATA").ok(), None);

    let mut candidates = Vec::new();
    if let Some(root) = &program_files {
        candidates.push(format!(r"{root}\PowerShell\7\pwsh.exe"));
    }
    if let Some(root) = &program_files_x86 {
        candidates.push(format!(r"{root}\PowerShell\7\pwsh.exe"));
    }
    if let Some(root) = &system_root {
        candidates.push(format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"));
        candidates.push(format!(r"{root}\System32\cmd.exe"));
    }
    if let Some(root) = &program_files {
        candidates.push(format!(r"{root}\Git\bin\bash.exe"));
        candidates.push(format!(r"{root}\Git\usr\bin\bash.exe"));
    }
    if let Some(root) = &program_files_x86 {
        candidates.push(format!(r"{root}\Git\bin\bash.exe"));
        candidates.push(format!(r"{root}\Git\usr\bin\bash.exe"));
    }
    if let Some(root) = &local_app_data {
        candidates.push(format!(r"{root}\Programs\Git\bin\bash.exe"));
        candidates.push(format!(r"{root}\Programs\Git\usr\bin\bash.exe"));
    }
    candidates
}

fn valid_mcp_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 32
        && bytes[0].is_ascii_lowercase()
        && bytes.iter().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-')
        })
}

fn valid_mcp_url(value: &str) -> bool {
    if value.len() > 2048 || hides_text(value) || value.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((scheme, rest)) = value.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = if authority.starts_with('[') {
        authority
            .split(']')
            .next()
            .map(|host| format!("{host}]"))
            .unwrap_or_default()
    } else {
        authority
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    match scheme {
        "https" => !host.is_empty(),
        "http" => matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]"),
        _ => false,
    }
}

pub fn require_id(value: &str, label: &str) -> BridgeResult<()> {
    let bytes = value.as_bytes();
    let ok = !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    if ok {
        Ok(())
    } else {
        Err(BridgeError::new(
            "CONTROL_INVALID_INPUT",
            format!("{label} is invalid"),
        ))
    }
}

pub(crate) fn resolve_workspace(raw: &str) -> BridgeResult<PathBuf> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err(BridgeError::new(
            "CONTROL_INVALID_INPUT",
            "workspace path must be absolute",
        ));
    }
    let resolved = path.canonicalize().map_err(|_| {
        BridgeError::new(
            "CONTROL_INVALID_INPUT",
            "workspace directory does not exist",
        )
    })?;
    if !resolved.is_dir() {
        return Err(BridgeError::new(
            "CONTROL_INVALID_INPUT",
            "workspace path must be a directory",
        ));
    }
    Ok(resolved)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_methods_and_models() {
        assert!(require_id("thread-1_ok", "id").is_ok());
        assert!(require_id("../escape", "id").is_err());
        assert!(require_id("", "id").is_err());
        assert!(valid_method("git.pr.create"));
        assert!(!valid_method("../x"));
        assert!(valid_model_token("anthropic/claude-sonnet-5-5"));
        assert!(valid_model_token("opus[1m]"));
        assert!(!valid_model_token("--dangerously-skip-permissions"));
        assert!(!valid_model_token("bad model"));
    }

    #[test]
    fn validates_start_input() {
        let workspace = std::env::temp_dir().to_string_lossy().into_owned();
        let base = EngineStartInput {
            engine_id: "t1".into(),
            workspace,
            backend: "native".into(),
            session_id: "s1".into(),
            behavior: None,
            model: Some("gpt-5.5".into()),
            connection_id: None,
            tool_connection_id: None,
            thinking: Some("high".into()),
            fast_mode: false,
            continue_from: None,
            browser_tools: false,
            browser_any_site: false,
            thread_tools: false,
            computer_tools: false,
            image_tools: false,
            folders: Vec::new(),
            no_nifra: false,
        };
        let normalized = base.clone().normalized().unwrap();
        assert_eq!(normalized.behavior, Some(Behavior::default()));
        assert!(EngineStartInput {
            backend: "bash".into(),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            fast_mode: true,
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            workspace: "relative/path".into(),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            browser_any_site: true,
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            browser_tools: true,
            browser_any_site: true,
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            computer_tools: true,
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            computer_tools: true,
            backend: "codex".into(),
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            image_tools: true,
            backend: "pi".into(),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            image_tools: true,
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            connection_id: Some("acct-1".into()),
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            connection_id: Some("https://bad.example".into()),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            connection_id: Some("acct-1".into()),
            backend: "codex".into(),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            connection_id: Some("acct-1".into()),
            model: None,
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            tool_connection_id: Some("claude-2".into()),
            backend: "claude-code".into(),
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            tool_connection_id: Some("claude-2".into()),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            tool_connection_id: Some("codex-1".into()),
            connection_id: Some("openai".into()),
            backend: "codex".into(),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            continue_from: Some("parent-1".into()),
            ..base.clone()
        }
        .normalized()
        .is_ok());
        assert!(EngineStartInput {
            continue_from: Some("s1".into()),
            ..base.clone()
        }
        .normalized()
        .is_err());
        assert!(EngineStartInput {
            continue_from: Some("../escape".into()),
            ..base
        }
        .normalized()
        .is_err());
    }

    #[test]
    fn validates_behavior_and_folders() {
        let root = std::env::temp_dir().join(format!("runraild-beh-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = root.join("app");
        let related = root.join("api");
        let inside = root.join("app/src");
        for dir in [&app, &related, &inside] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let mut grants = BTreeMap::new();
        grants.insert("github".into(), "read".into());
        grants.insert("mcp:docs".into(), "ask".into());
        let behavior = Behavior {
            mode: "auto".into(),
            effort: "high".into(),
            permission_default: "ask".into(),
            rules: vec![PermissionRule {
                tool: "edit_file".into(),
                pattern: "*".into(),
                policy: "allow".into(),
            }],
            instructions: Some("Use pnpm.".into()),
            shell: Some("/bin/sh".into()),
            integrations: Some(grants),
        };
        assert!(behavior.validate().is_ok());
        let contents = behavior.file_contents();
        assert_eq!(contents["version"], 1);
        assert_eq!(contents["permissions"]["rules"][0]["match"], "*");
        assert_eq!(contents["instructions"]["text"], "Use pnpm.");
        assert_eq!(contents["integrations"]["mcp:docs"], "ask");

        assert!(Behavior {
            mode: "yolo".into(),
            ..Behavior::default()
        }
        .validate()
        .is_err());
        assert!(Behavior {
            instructions: Some("a\0b".into()),
            ..Behavior::default()
        }
        .validate()
        .is_err());
        assert!(Behavior {
            shell: Some("relative/sh".into()),
            ..Behavior::default()
        }
        .validate()
        .is_err());
        assert!(Behavior {
            shell: Some("/usr/bin/true".into()),
            ..Behavior::default()
        }
        .validate()
        .is_err());

        let named = related.to_string_lossy().into_owned();
        let input = EngineStartInput {
            engine_id: "t1".into(),
            workspace: app.to_string_lossy().into_owned(),
            backend: "native".into(),
            session_id: "s1".into(),
            behavior: Some(behavior),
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
            folders: vec![
                named.clone(),
                named.clone(),
                inside.to_string_lossy().into_owned(),
                root.join("missing").to_string_lossy().into_owned(),
            ],
            no_nifra: false,
        };
        let normalized = input.clone().normalized().unwrap();
        assert_eq!(
            normalized.folders,
            vec![related
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .into_owned()]
        );
        assert!(EngineStartInput {
            folders: vec![named; 9],
            ..input
        }
        .normalized()
        .is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn write_config_atomic_creates_0600_file() {
        let dir = std::env::temp_dir().join(format!("runraild-cfg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        write_config_atomic(&path, br#"{"version":1}"#).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), br#"{"version":1}"#);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loads_valid_scoped_mcp_servers_and_drops_invalid() {
        let root = std::env::temp_dir().join(format!("runraild-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let project = root.join("proj");
        let other = root.join("other");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let store = root.join("mcp-servers.json");
        let project_canon = project
            .canonicalize()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let other_canon = other.canonicalize().unwrap().to_string_lossy().into_owned();

        assert!(load_mcp_section(&store, &project_canon).is_none());

        std::fs::write(&store, b"{not json").unwrap();
        assert!(load_mcp_section(&store, &project_canon).is_none());

        let doc = json!({
            "version": 1,
            "servers": [
                {
                    "name": "global",
                    "command": "npx",
                    "args": ["-y", "global-mcp"],
                    "env": ["API_KEY"],
                    "enabled": true
                },
                {
                    "name": "paused",
                    "command": "uvx",
                    "enabled": false
                },
                {
                    "name": "db",
                    "command": "npx",
                    "args": ["-y", "db-mcp"],
                    "env": ["DB_URL"],
                    "project": project_canon,
                    "enabled": true
                },
                {
                    "name": "otherproj",
                    "command": "npx",
                    "args": [],
                    "env": [],
                    "project": other_canon,
                    "enabled": true
                },
                { "name": "BadName", "command": "npx" },
                { "name": "spaced", "command": "npx -y" },
                { "name": "flag", "command": "--help" },
                { "name": "hidden", "command": "npx", "args": ["ok\u{202E}bad"] },
                { "name": "tokenonly", "command": "npx", "bearerEnv": "TOKEN" },
                { "name": "badenv", "command": "npx", "env": ["TOKEN=1"] },
                { "name": "extra", "command": "npx", "unknown": true }
            ]
        });
        std::fs::write(&store, serde_json::to_vec(&doc).unwrap()).unwrap();

        let here = load_mcp_section(&store, &project_canon).unwrap();
        let list = here["servers"].as_array().unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(
            list[0],
            json!({
                "name": "global",
                "command": "npx",
                "args": ["-y", "global-mcp"],
                "env": ["API_KEY"],
                "enabled": true
            })
        );
        assert_eq!(
            list[1],
            json!({
                "name": "paused",
                "command": "uvx",
                "args": [],
                "env": [],
                "enabled": false
            })
        );
        assert_eq!(
            list[2],
            json!({
                "name": "db",
                "command": "npx",
                "args": ["-y", "db-mcp"],
                "env": ["DB_URL"],
                "enabled": true
            })
        );

        let elsewhere = load_mcp_section(&store, &other_canon).unwrap();
        assert_eq!(elsewhere["servers"].as_array().unwrap().len(), 3);

        let mut many = Vec::new();
        for i in 0..20 {
            many.push(json!({ "name": format!("s{i}"), "command": "npx" }));
        }
        std::fs::write(
            &store,
            serde_json::to_vec(&json!({ "version": 1, "servers": many })).unwrap(),
        )
        .unwrap();
        assert_eq!(
            load_mcp_section(&store, &project_canon).unwrap()["servers"]
                .as_array()
                .unwrap()
                .len(),
            MAX_MCP_SERVERS
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
