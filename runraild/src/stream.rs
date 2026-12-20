//! Per-engine loopback SSE event streaming, cursor tracking, reconnect backoff, and batching.

use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::json;

use crate::error::BridgeError;
use crate::http::{self, ChunkDecoder, SseEvent, SseParser};
use crate::supervisor::Engine;

/// Delivers one serialized NDJSON event line to a subscribed client.
pub type EventSink = Arc<dyn Fn(String) -> bool + Send + Sync>;

const STREAM_HEAD_TIMEOUT: Duration = Duration::from_secs(10);
const BATCH_INTERVAL: Duration = Duration::from_millis(16);
const BATCH_FRAMES: usize = 64;
const MAX_SSE_EVENT_BYTES: usize = 1_048_576 + 4096;
const REPLAY_EVENTS: u32 = 4096;

/// Ends one event stream immediately by shutting down its loopback TCP socket.
#[derive(Debug, Default)]
pub struct StreamStop {
    stopped: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
}

impl StreamStop {
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        if let Ok(mut socket) = self.socket.lock() {
            if let Some(socket) = socket.take() {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }
    }

    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }

    fn watch(&self, stream: &TcpStream) -> std::io::Result<bool> {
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

    fn unwatch(&self) {
        if let Ok(mut socket) = self.socket.lock() {
            *socket = None;
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Cursor {
    pub(crate) seq: i64,
    pub(crate) live: Option<u64>,
}

enum StreamEnd {
    Stopped,
    Failed(BridgeError),
}

pub(crate) fn run_stream(
    engine: Arc<Engine>,
    mut cursor: Cursor,
    stop: Arc<StreamStop>,
    sink: EventSink,
) {
    let engine_id = engine.input.engine_id.as_str();
    let mut attempt: u32 = 0;
    let mut reported = false;
    loop {
        if stop.is_stopped() || engine.exited.load(Ordering::Acquire) {
            break;
        }
        let end = stream_once(&engine, &mut cursor, &stop, &sink, &mut || {
            attempt = 0;
            if reported {
                let line = json!({
                    "event": "control:stream",
                    "engineId": engine_id,
                    "state": "connected",
                })
                .to_string();
                if !sink(line) {
                    stop.stop();
                }
                reported = false;
            }
        });
        match end {
            StreamEnd::Stopped => break,
            StreamEnd::Failed(error) => {
                if stop.is_stopped() || engine.exited.load(Ordering::Acquire) {
                    break;
                }
                if !reported {
                    let line = json!({
                        "event": "control:stream",
                        "engineId": engine_id,
                        "state": "reconnecting",
                        "code": error.code,
                    })
                    .to_string();
                    if !sink(line) {
                        break;
                    }
                    reported = true;
                }
                attempt = attempt.saturating_add(1);
                let delay = Duration::from_millis((150_u64 << attempt.min(5)).min(4_000));
                let deadline = Instant::now() + delay;
                while Instant::now() < deadline {
                    if stop.is_stopped() || engine.exited.load(Ordering::Acquire) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
            }
        }
    }
}

fn stream_once(
    engine: &Engine,
    cursor: &mut Cursor,
    stop: &StreamStop,
    sink: &EventSink,
    opened: &mut dyn FnMut(),
) -> StreamEnd {
    let stream = match http::connect(engine.address) {
        Ok(stream) => stream,
        Err(error) => return StreamEnd::Failed(error),
    };
    match stop.watch(&stream) {
        Ok(true) => {}
        Ok(false) => return StreamEnd::Stopped,
        Err(error) => return StreamEnd::Failed(error.into()),
    }
    let end = read_stream(engine, stream, cursor, stop, sink, opened);
    stop.unwatch();
    end
}

fn read_stream(
    engine: &Engine,
    mut stream: TcpStream,
    cursor: &mut Cursor,
    stop: &StreamStop,
    sink: &EventSink,
    opened: &mut dyn FnMut(),
) -> StreamEnd {
    let fail = |error: BridgeError| {
        if stop.is_stopped() {
            StreamEnd::Stopped
        } else {
            StreamEnd::Failed(error)
        }
    };
    if stream.set_read_timeout(Some(STREAM_HEAD_TIMEOUT)).is_err() {
        return fail(BridgeError::new(
            "CONTROL_STREAM_FAILED",
            "event stream could not be configured",
        ));
    }
    let live = cursor
        .live
        .map(|value| format!("&afterLiveSeq={value}"))
        .unwrap_or_default();
    let request = format!(
        "GET /events?afterSeq={}&maxEvents={REPLAY_EVENTS}{live} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nAccept: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n",
        cursor.seq, engine.address, engine.token
    );
    if let Err(error) = stream.write_all(request.as_bytes()) {
        return fail(error.into());
    }
    let mut buffer = vec![0_u8; 64 * 1024];
    let mut pending = Vec::new();
    let head_deadline = Instant::now() + STREAM_HEAD_TIMEOUT;
    let (head, consumed) = loop {
        if stop.is_stopped() {
            return StreamEnd::Stopped;
        }
        match stream.read(&mut buffer) {
            Ok(0) => {
                return fail(BridgeError::new(
                    "CONTROL_STREAM_CLOSED",
                    "event stream closed",
                ))
            }
            Ok(count) => {
                pending.extend_from_slice(&buffer[..count]);
                if Instant::now() > head_deadline {
                    return fail(BridgeError::new(
                        "CONTROL_TIMEOUT",
                        "event stream did not respond",
                    ));
                }
                match http::parse_head(&pending) {
                    Ok(Some(parsed)) => break parsed,
                    Ok(None) => {}
                    Err(error) => return fail(error),
                }
            }
            Err(error) if is_timeout(&error) => {
                return fail(BridgeError::new(
                    "CONTROL_TIMEOUT",
                    "event stream did not respond",
                ))
            }
            Err(error) => return fail(error.into()),
        }
    };
    if head.status != 200 || !head.content_type.starts_with("text/event-stream") {
        return fail(
            BridgeError::new("CONTROL_STREAM_REJECTED", "event stream was rejected")
                .with_status(head.status),
        );
    }
    opened();
    let mut decoder = head.chunked.then(ChunkDecoder::default);
    let mut parser = SseParser::new(MAX_SSE_EVENT_BYTES);
    let mut events: Vec<SseEvent> = Vec::new();
    let mut batch: Vec<BatchFrame> = Vec::new();
    let mut batch_started: Option<Instant> = None;
    let mut decoded = Vec::new();
    let mut input = pending.split_off(consumed);
    let mut read_timeout = Some(STREAM_HEAD_TIMEOUT);
    loop {
        if !input.is_empty() {
            decoded.clear();
            let bytes: &[u8] = match decoder.as_mut() {
                Some(decoder) => {
                    if let Err(error) = decoder.push(&input, &mut decoded) {
                        return fail(error);
                    }
                    &decoded
                }
                None => &input,
            };
            if let Err(error) = parser.push(bytes, &mut events) {
                return fail(error);
            }
            input.clear();
            for event in events.drain(..) {
                let kind = match event.event.as_str() {
                    "runrail.event" => "event",
                    "runrail.live" => "live",
                    _ => continue,
                };
                if serde_json::from_str::<IgnoredAny>(&event.data).is_err() {
                    return fail(BridgeError::new(
                        "CONTROL_INVALID_EVENT",
                        "event frame is invalid",
                    ));
                }
                let cursors = frame_cursors(&event.data);
                if kind == "event" {
                    if let Some(seq) = cursors.seq.as_ref().and_then(serde_json::Number::as_i64) {
                        cursor.seq = cursor.seq.max(seq);
                    }
                } else if let Some(live) = cursors
                    .live_seq
                    .as_ref()
                    .and_then(serde_json::Number::as_u64)
                {
                    cursor.live = Some(cursor.live.unwrap_or(0).max(live));
                }
                batch.push(BatchFrame {
                    kind,
                    raw_json: event.data,
                });
                batch_started.get_or_insert_with(Instant::now);
            }
            if decoder.as_ref().is_some_and(ChunkDecoder::is_done) {
                if !flush_batch(
                    sink,
                    &engine.input.engine_id,
                    &mut batch,
                    &mut batch_started,
                    stop.is_stopped(),
                ) {
                    return StreamEnd::Stopped;
                }
                return fail(BridgeError::new(
                    "CONTROL_STREAM_CLOSED",
                    "event stream closed",
                ));
            }
        }
        if (batch.len() >= BATCH_FRAMES
            || batch_started.is_some_and(|started| started.elapsed() >= BATCH_INTERVAL))
            && !flush_batch(
                sink,
                &engine.input.engine_id,
                &mut batch,
                &mut batch_started,
                stop.is_stopped(),
            )
        {
            return StreamEnd::Stopped;
        }
        if stop.is_stopped() {
            return StreamEnd::Stopped;
        }
        let wait = batch_started.map(|started| {
            BATCH_INTERVAL
                .saturating_sub(started.elapsed())
                .max(Duration::from_millis(1))
        });
        if wait != read_timeout {
            if stream.set_read_timeout(wait).is_err() {
                return fail(BridgeError::new(
                    "CONTROL_STREAM_FAILED",
                    "event stream could not be configured",
                ));
            }
            read_timeout = wait;
        }
        match stream.read(&mut buffer) {
            Ok(0) => {
                let _ = flush_batch(
                    sink,
                    &engine.input.engine_id,
                    &mut batch,
                    &mut batch_started,
                    stop.is_stopped(),
                );
                return fail(BridgeError::new(
                    "CONTROL_STREAM_CLOSED",
                    "event stream closed",
                ));
            }
            Ok(count) => input.extend_from_slice(&buffer[..count]),
            Err(error) if is_timeout(&error) => {}
            Err(error) => {
                let _ = flush_batch(
                    sink,
                    &engine.input.engine_id,
                    &mut batch,
                    &mut batch_started,
                    stop.is_stopped(),
                );
                return fail(error.into());
            }
        }
    }
}

struct BatchFrame {
    kind: &'static str,
    raw_json: String,
}

#[derive(Deserialize, Default)]
struct FrameCursors {
    seq: Option<serde_json::Number>,
    #[serde(rename = "liveSeq")]
    live_seq: Option<serde_json::Number>,
}

fn frame_cursors(json: &str) -> FrameCursors {
    if !json.trim_start().starts_with('{') {
        return FrameCursors::default();
    }
    serde_json::from_str(json).unwrap_or_default()
}

fn encode_batch(engine_id: &str, batch: &[BatchFrame]) -> String {
    let encoded_id = serde_json::to_string(engine_id).unwrap_or_else(|_| "\"\"".into());
    let mut out = String::with_capacity(
        64 + batch
            .iter()
            .map(|frame| frame.raw_json.len() + 24)
            .sum::<usize>(),
    );
    out.push_str("{\"event\":\"engine:batch\",\"engineId\":");
    out.push_str(&encoded_id);
    out.push_str(",\"frames\":[");
    for (idx, frame) in batch.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str("{\"kind\":\"");
        out.push_str(frame.kind);
        out.push_str("\",\"data\":");
        out.push_str(frame.raw_json.trim());
        out.push('}');
    }
    out.push_str("]}");
    out
}

fn flush_batch(
    sink: &EventSink,
    engine_id: &str,
    batch: &mut Vec<BatchFrame>,
    started: &mut Option<Instant>,
    stopped: bool,
) -> bool {
    *started = None;
    let mut keep_going = true;
    if !batch.is_empty() && !stopped {
        keep_going = sink(encode_batch(engine_id, batch));
    }
    batch.clear();
    keep_going
}

fn is_timeout(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_pass_raw_frames_and_cursors() {
        let payloads: Arc<Mutex<Vec<String>>> = Arc::default();
        let seen = Arc::clone(&payloads);
        let sink: EventSink = Arc::new(move |payload| {
            seen.lock().unwrap().push(payload);
            true
        });
        let frame = r#"{"seq":7,"type":"assistant.delta","text":"hi"}"#;
        let mut batch = vec![BatchFrame {
            kind: "event",
            raw_json: format!(" {frame}\n"),
        }];
        let mut started = Some(Instant::now());
        assert!(flush_batch(&sink, "t1", &mut batch, &mut started, false));
        assert!(batch.is_empty() && started.is_none());
        assert_eq!(
            payloads.lock().unwrap().as_slice(),
            [format!(
                r#"{{"event":"engine:batch","engineId":"t1","frames":[{{"kind":"event","data":{frame}}}]}}"#
            )]
        );
        assert_eq!(frame_cursors(frame).seq.and_then(|s| s.as_i64()), Some(7));
        assert_eq!(
            frame_cursors(r#"{"liveSeq":3}"#)
                .live_seq
                .and_then(|l| l.as_u64()),
            Some(3)
        );
        assert!(frame_cursors("[7]").seq.is_none());

        let mut stopped = vec![BatchFrame {
            kind: "live",
            raw_json: "{}".into(),
        }];
        assert!(flush_batch(&sink, "t1", &mut stopped, &mut None, true));
        assert!(stopped.is_empty());
        assert_eq!(payloads.lock().unwrap().len(), 1);
    }
}
