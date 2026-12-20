//! Shared supervisor, RPC, and SSE stream cursor helpers for `runrail control` clients.

use std::io::Read;
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::error::{BridgeError, BridgeResult};

pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(90);
pub const RPC_TIMEOUT: Duration = Duration::from_secs(120);
/// Turn-bearing methods resolve when the turn ends; cancellation goes through a second request.
pub const LONG_RPC_TIMEOUT: Duration = Duration::from_secs(4 * 60 * 60);
pub const MAX_RPC_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;
pub const MONITOR_INTERVAL: Duration = Duration::from_millis(500);
/// How long the engine has to answer the stream request with its response head.
pub const STREAM_HEAD_TIMEOUT: Duration = Duration::from_secs(10);
pub const BATCH_INTERVAL: Duration = Duration::from_millis(16);
pub const BATCH_FRAMES: usize = 64;
/// Server frames are capped at 1 MiB; allow the SSE field prefix on top.
pub const MAX_SSE_EVENT_BYTES: usize = 1_048_576 + 4096;
pub const REPLAY_EVENTS: u32 = 4096;

pub const LONG_METHODS: &[&str] = &[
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

/// Engine start refusals clients handle by name; every other failure stays a start failure.
pub const START_REFUSALS: [&str; 3] = [
    "CONNECTION_NOT_FOUND",
    "CONNECTION_INVALID",
    "ENDPOINT_DENIED",
];

pub fn is_long_method(method: &str) -> bool {
    LONG_METHODS.contains(&method)
}

pub fn rpc_timeout(method: &str) -> Duration {
    if is_long_method(method) {
        LONG_RPC_TIMEOUT
    } else {
        RPC_TIMEOUT
    }
}

/// Keeps the last 4 KiB of stderr in memory for extracting a stable error code; never logged.
pub fn drain_tail(mut stderr: impl Read, tail: &Mutex<Vec<u8>>) {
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

/// A start the engine refused for a reason the user can act on keeps that reason as its code.
pub fn start_error_code<'a>(code: &'a str, detail: Option<&'a str>) -> &'a str {
    detail
        .filter(|detail| START_REFUSALS.contains(detail))
        .unwrap_or(code)
}

/// Finds the last stable error code token (for example `BEHAVIOR_CONFIG_INVALID`) in engine
/// stderr so failures are diagnosable without surfacing free-form process output.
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

pub fn bounded_code(value: Option<&str>) -> String {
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

pub fn bounded_message(value: Option<&str>) -> String {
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

/// Ends one event stream immediately by shutting down its loopback TCP socket.
#[derive(Debug, Default)]
pub struct StreamStop {
    stopped: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
}

impl StreamStop {
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        if let Ok(mut socket) = self.socket.lock() {
            if let Some(socket) = socket.take() {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }
    }

    pub fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    /// Lets `stop` reach this socket; false when the stream was stopped first. The flag is read
    /// under the lock `stop` takes after setting it, so a stop never misses the socket.
    pub fn watch(&self, stream: &TcpStream) -> std::io::Result<bool> {
        let clone = stream.try_clone()?;
        let mut socket = self
            .socket
            .lock()
            .map_err(|_| std::io::Error::other("stream stop lock poisoned"))?;
        if self.is_stopped() {
            return Ok(false);
        }
        *socket = Some(clone);
        Ok(true)
    }

    pub fn unwatch(&self) {
        if let Ok(mut socket) = self.socket.lock() {
            *socket = None;
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Cursor {
    pub seq: i64,
    pub live: Option<u64>,
}

#[derive(Debug, Deserialize, Default)]
pub struct FrameCursors {
    pub seq: Option<serde_json::Number>,
    #[serde(rename = "liveSeq")]
    pub live_seq: Option<serde_json::Number>,
}

/// Reads a frame's cursors without building its tree. A frame that is not an object, or whose
/// cursors are not numbers, has none.
pub fn frame_cursors(json: &str) -> FrameCursors {
    if !json.trim_start().starts_with('{') {
        return FrameCursors::default();
    }
    serde_json::from_str(json).unwrap_or_default()
}

pub fn is_timeout(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    )
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rpc_errors_are_bounded_and_coded() {
        let ok = parse_rpc_response(200, br#"{"ok":true,"result":{"a":1}}"#).unwrap();
        assert_eq!(ok, json!({ "a": 1 }));
        let err = parse_rpc_response(
            409,
            br#"{"ok":false,"error":{"code":"CONTROL_TASK_BUSY","message":"task is busy"}}"#,
        )
        .unwrap_err();
        assert_eq!(err.code, "CONTROL_TASK_BUSY");
        assert_eq!(err.status, Some(409));
        let err = parse_rpc_response(401, br#"{"ok":false,"error":"CONTROL_UNAUTHORIZED"}"#)
            .unwrap_err();
        assert_eq!(err.code, "CONTROL_UNAUTHORIZED");
        let bad =
            parse_rpc_response(500, br#"{"ok":false,"error":{"code":"bad code"}}"#).unwrap_err();
        assert_eq!(bad.code, "CONTROL_REQUEST_FAILED");
        assert!(parse_rpc_response(200, b"not json").is_err());
    }

    #[test]
    fn stderr_code_extraction_and_start_refusals() {
        assert_eq!(
            error_code_in(b"error: BEHAVIOR_CONFIG_INVALID\n"),
            Some("BEHAVIOR_CONFIG_INVALID".into())
        );
        assert_eq!(error_code_in(b"plain failure with sk-secret-123"), None);
        assert_eq!(
            start_error_code("CONTROL_START_FAILED", Some("CONNECTION_NOT_FOUND")),
            "CONNECTION_NOT_FOUND"
        );
        assert_eq!(
            start_error_code("CONTROL_START_FAILED", Some("BEHAVIOR_CONFIG_INVALID")),
            "CONTROL_START_FAILED"
        );
        assert_eq!(
            start_error_code("CONTROL_START_FAILED", None),
            "CONTROL_START_FAILED"
        );
    }

    #[test]
    fn frame_cursors_handles_valid_and_invalid_json() {
        assert_eq!(
            frame_cursors(r#" {"seq":7,"type":"assistant.delta"}"#)
                .seq
                .and_then(|s| s.as_i64()),
            Some(7)
        );
        assert_eq!(
            frame_cursors(r#"{"liveSeq":3}"#)
                .live_seq
                .and_then(|l| l.as_u64()),
            Some(3)
        );
        assert!(frame_cursors("[7]").seq.is_none());
        assert!(frame_cursors(r#"{"seq":"7"}"#).seq.is_none());
    }

    #[test]
    fn rpc_timeout_distinguishes_long_methods() {
        assert_eq!(rpc_timeout("task.start"), LONG_RPC_TIMEOUT);
        assert_eq!(rpc_timeout("control.describe"), RPC_TIMEOUT);
    }
}
