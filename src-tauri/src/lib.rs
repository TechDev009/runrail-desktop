//! Tauri host for the Runrail desktop app.
//!
//! The renderer never sees engine tokens, never spawns processes, and never reads arbitrary
//! paths. It talks to Runrail only through the typed commands below; the host validates every
//! input, runs blocking work off the main thread, and forwards engine events as batches.
//!
//! Credentials have their own narrow path: a typed key goes through `connection_secret_set`
//! (or is read from the clipboard by the host) straight to the engine's write-only endpoint.
//! The generic `control_rpc` channel refuses anything that names or carries a credential, and
//! no command returns one.

#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod agents;
mod android;
#[cfg(debug_assertions)]
mod automation;
mod background;
mod computer;
mod connections;
mod custom_screen;
mod daemon_client;
mod desktop;
mod engine;
mod error;
mod fcg;
mod github_relay;
mod github_reviews;
mod http;
mod mcp;
mod notify;
#[cfg(target_os = "linux")]
mod open_in;
mod other_tools;
mod pages;
mod phone;
mod preview;
mod preview_agent;
mod preview_file;
mod platform;
#[cfg(target_os = "linux")]
mod preview_gtk;
mod process;
mod quick;
mod remote;
mod report;
#[cfg(target_os = "macos")]
mod responsibility;
mod shells;
mod sign_ins;
mod simulator;
mod skills;
mod store;
mod tailscale;
mod test_runner;
#[cfg(target_os = "macos")]
mod titlebar;
mod update;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod voice;
mod wake;
mod workspace;
mod ide_files;
mod large_file;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use zeroize::Zeroizing;

use connections::CredentialStorage;
use desktop::{login, power, startup, window_state};
use engine::{EngineInfo, EngineStartInput, Supervisor};
use error::{BridgeError, BridgeResult};
use workspace::{approvals, canonical_workspace, inspect, instructions, resolve_workspace, starters, WorkspaceInfo};

struct HostState {
    supervisor: Arc<Supervisor>,
    daemon: Arc<daemon_client::DaemonBridge>,
    startup: startup::Startup,
    keep_awake: power::KeepAwake,
    background: background::Background,
    quit_guard: AtomicBool,
    /// The page saved its state for quitting, or the wait for it ran out.
    saved_for_exit: AtomicBool,
    asked_to_save: AtomicBool,
}

/// How long quitting waits for the page to save what changed in its last moments.
const SAVE_ON_EXIT_WAIT: std::time::Duration = std::time::Duration::from_millis(1_500);

async fn blocking<T, F>(work: F) -> BridgeResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> BridgeResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| BridgeError::new("HOST_TASK_FAILED", "host task failed"))?
}

#[tauri::command]
async fn engine_start(state: State<'_, HostState>, input: EngineStartInput) -> BridgeResult<EngineInfo> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if let Some(result) = daemon.try_start_engine(&input) {
            return result;
        }
        supervisor.start(input)
    })
    .await
}

#[tauri::command]
async fn engine_stop(state: State<'_, HostState>, engine_id: String) -> BridgeResult<()> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if daemon.owns_engine(&engine_id) {
            daemon.stop_engine(&engine_id)
        } else {
            supervisor.stop(&engine_id)
        }
    })
    .await
}

#[tauri::command]
async fn engine_list(state: State<'_, HostState>) -> BridgeResult<Vec<EngineInfo>> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || Ok(daemon.merge_list(supervisor.list()?))).await
}

#[tauri::command]
async fn control_rpc(app: tauri::AppHandle, state: State<'_, HostState>, engine_id: String, method: String, params: Value) -> BridgeResult<Value> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if engine_id == connections::SYSTEM_ENGINE_ID && method == "git.pr.review.threads" {
            connections::guard_renderer_rpc(&engine_id, &method, &params)?;
            let fields = params.as_object().ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "review thread request must be an object"))?;
            if fields.get("host").and_then(Value::as_str).is_some_and(|host| host != "github.com") {
                return Err(BridgeError::new("GITHUB_HOST_UNSUPPORTED", "native review feedback currently supports github.com only"));
            }
            let owner = fields.get("owner").and_then(Value::as_str).ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "review thread owner is required"))?;
            let repo = fields.get("repo").and_then(Value::as_str).ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "review thread repository is required"))?;
            let number = fields.get("number").and_then(Value::as_u64).ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "review thread pull request number is required"))?;
            return github_reviews::review_threads(owner, repo, number);
        }
        if method == "memory.settings.set" {
            confirm_memory_provider(&app, &params)?;
        }
        if let Some(prompt) = github_reviews::pull_request_write(&method, &params) {
            confirm_write(&app, &prompt?)?;
        }
        if daemon.owns_engine(&engine_id) {
            connections::guard_renderer_rpc(&engine_id, &method, &params)?;
            daemon.engine_rpc(&engine_id, &method, params)
        } else {
            supervisor.renderer_rpc(&engine_id, &method, params)
        }
    })
    .await
}

/// A memory provider is a program the engine starts, or an address memories are sent to. Like an
/// MCP server, the person confirms it in a dialog the page cannot draw or click.
fn confirm_memory_provider(app: &tauri::AppHandle, params: &Value) -> BridgeResult<()> {
    let Some(line) = connections::memory_provider_line(params)? else { return Ok(()) };
    let allowed = app
        .dialog()
        .message(format!("Use this as your memory provider?\n\n{}\n\nRunrail will run it, or send it what it remembers, in every project.", connections::visible_text(&line)))
        .title("Save memory provider?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Save".into(), "Don't save".into()))
        .blocking_show();
    if allowed { Ok(()) } else { Err(BridgeError::new("MEMORY_PROVIDER_DECLINED", "The person did not save the memory provider.").with_status(403)) }
}

fn confirm_write(app: &tauri::AppHandle, prompt: &github_reviews::WritePrompt) -> BridgeResult<()> {
    #[cfg(debug_assertions)]
    let queued = automation::dialog_answer(prompt.title, &prompt.message);
    #[cfg(not(debug_assertions))]
    let queued = None;
    let allowed = queued.unwrap_or_else(|| {
        app.dialog()
            .message(prompt.message.clone())
            .title(prompt.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(prompt.accept.into(), "Cancel".into()))
            .blocking_show()
    });
    if allowed { Ok(()) } else { Err(BridgeError::new("PR_WRITE_DECLINED", "The person did not confirm the GitHub write.").with_status(403)) }
}

/// Starts (or returns) the engine that owns connections and sign-ins. It has no project: the
/// host fixes its folder, so connections work before any project is open.
#[tauri::command]
async fn system_engine(state: State<'_, HostState>) -> BridgeResult<EngineInfo> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.system()).await
}

#[tauri::command]
async fn github_relay_status() -> BridgeResult<github_relay::RelayStatus> {
    blocking(|| Ok(github_relay::status())).await
}

/// Starts GitHub App pairing. The one-time state and client token are generated and handled only
/// in Rust; the renderer receives status metadata, never the bearer token.
#[tauri::command]
async fn github_relay_pair() -> BridgeResult<github_relay::RelayStatus> {
    blocking(|| {
        github_relay::pair(|url| {
            tauri_plugin_opener::open_url(url, None::<&str>)
                .map_err(|_| BridgeError::new("GITHUB_RELAY_OPEN_FAILED", "the GitHub App installation page could not be opened"))
        })
    })
    .await
}

#[tauri::command]
async fn github_relay_unpair() -> BridgeResult<github_relay::RelayStatus> {
    blocking(github_relay::unpair).await
}

#[tauri::command]
async fn github_relay_fetch_events() -> BridgeResult<Vec<github_relay::RelayEvent>> {
    blocking(github_relay::fetch_events).await
}

#[tauri::command]
async fn github_relay_acknowledge(delivery_ids: Vec<String>) -> BridgeResult<()> {
    blocking(move || github_relay::acknowledge(delivery_ids)).await
}

/// Write-only: stores a key for a connection. Nothing reads it back; the answer is the
/// connection record without the key.
/// `tool` names a coding-tool connection's key rather than an account's, `connector` a built-in
/// connector's, `mcp` the secret of the app a remote MCP server signs in with, `mcp_variable` a
/// value for a variable an MCP server names.
#[tauri::command]
async fn connection_secret_set(state: State<'_, HostState>, connection_id: String, secret: String, tool: Option<bool>, connector: Option<bool>, mcp: Option<bool>, mcp_variable: Option<bool>) -> BridgeResult<Value> {
    let secret = Zeroizing::new(secret);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.store_secret_for(connections::secret_owner(tool, connector, mcp, mcp_variable), &connection_id, secret)).await
}

/// Same as `connection_secret_set`, but the host reads the clipboard itself so the key never
/// enters the web view.
#[tauri::command]
async fn connection_secret_from_clipboard(state: State<'_, HostState>, connection_id: String, tool: Option<bool>, connector: Option<bool>, mcp: Option<bool>, mcp_variable: Option<bool>) -> BridgeResult<Value> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if !connections::valid_connection_id(&connection_id) {
            return Err(BridgeError::new("CONTROL_INVALID_INPUT", "connection id is invalid"));
        }
        let secret = connections::read_clipboard_secret()?;
        supervisor.store_secret_for(connections::secret_owner(tool, connector, mcp, mcp_variable), &connection_id, secret)
    })
    .await
}

/// Opens the sign-in page for a running sign-in. The renderer names the sign-in, never a URL:
/// the address comes from the engine and must be https on a host that flow declares.
#[tauri::command]
async fn auth_open(state: State<'_, HostState>, login_id: String) -> BridgeResult<()> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        let url = supervisor.sign_in_url(&login_id)?;
        tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
            .map_err(|_| BridgeError::new("OPEN_FAILED", "could not open the sign-in page"))
    })
    .await
}

/// Hands over what the user pasted to finish a sign-in (the address they landed on, or a code).
/// It can carry a one-time code, so it skips the generic channel like a key does.
#[tauri::command]
async fn auth_submit_input(state: State<'_, HostState>, login_id: String, input: String) -> BridgeResult<Value> {
    let input = Zeroizing::new(input);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.submit_sign_in_input(&login_id, input)).await
}

#[tauri::command]
async fn control_health(state: State<'_, HostState>, engine_id: String) -> BridgeResult<Value> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if daemon.owns_engine(&engine_id) {
            daemon.engine_health(&engine_id)
        } else {
            supervisor.health(&engine_id)
        }
    })
    .await
}

#[tauri::command]
async fn control_stream_start(
    state: State<'_, HostState>,
    engine_id: String,
    after_seq: i64,
    after_live_seq: Option<u64>,
    on_batch: Channel,
) -> BridgeResult<()> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    // A channel, not an event: past 8 KB the page fetches the batch and parses it as JSON instead
    // of parsing it as script, several times cheaper for large ones (docs/PERFORMANCE.md).
    let sink: engine::BatchSink = Arc::new(move |payload| {
        let _ = on_batch.send(InvokeResponseBody::Json(payload));
    });
    blocking(move || {
        if daemon.owns_engine(&engine_id) {
            daemon.stream_start(&engine_id, after_seq, after_live_seq, sink)
        } else {
            supervisor.stream_start(&engine_id, after_seq, after_live_seq, sink)
        }
    })
    .await
}

#[tauri::command]
async fn control_stream_stop(state: State<'_, HostState>, engine_id: String) -> BridgeResult<()> {
    let daemon = Arc::clone(&state.daemon);
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        if daemon.owns_engine(&engine_id) {
            daemon.stream_stop(&engine_id)
        } else {
            supervisor.stream_stop(&engine_id)
        }
    })
    .await
}

#[tauri::command]
async fn thread_forget(state: State<'_, HostState>, session_id: String) -> BridgeResult<()> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.forget_thread(&session_id)).await
}

/// Opens the native file picker for a plugin archive (`.tar`, `.tgz`, `.tar.gz`). The engine reads
/// and checks the archive; the host only hands back the chosen file's path.
#[tauri::command]
async fn archive_pick(app: tauri::AppHandle) -> BridgeResult<Option<String>> {
    blocking(move || {
        let Some(picked) = app.dialog().file().set_title("Choose a plugin archive").add_filter("Plugin archive", &["tar", "tgz", "gz"]).blocking_pick_file() else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|_| BridgeError::new("ARCHIVE_INVALID", "selected file is not a local path"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
async fn workspace_inspect(path: String) -> BridgeResult<WorkspaceInfo> {
    blocking(move || resolve_workspace(&path).map(|path| inspect(&path))).await
}

/// Opens the native folder picker. The dialog runs in the host so the renderer needs no file
/// system or dialog permission, and the folder chosen there is approved as a project. `near` only
/// says where the dialog opens, such as where an imported session was recorded; it approves nothing.
#[tauri::command]
async fn workspace_pick(app: tauri::AppHandle, near: Option<String>, related: Option<bool>) -> BridgeResult<Option<WorkspaceInfo>> {
    blocking(move || {
        #[cfg(debug_assertions)]
        let queued = automation::picked_folder();
        #[cfg(not(debug_assertions))]
        let queued = None;
        let path = match queued {
            Some(path) => path,
            None => {
                let start = near.as_deref().and_then(|folder| canonical_workspace(folder).ok());
                let title = if related == Some(true) {
                    "Add a related folder"
                } else if start.is_some() {
                    "Add the session's folder as a project"
                } else {
                    "Open project folder"
                };
                let mut dialog = app.dialog().file().set_title(title);
                if let Some(folder) = start {
                    dialog = dialog.set_directory(folder);
                }
                let Some(picked) = dialog.blocking_pick_folder() else {
                    return Ok(None);
                };
                picked
                    .into_path()
                    .map_err(|_| BridgeError::new("WORKSPACE_INVALID", "selected folder is not a local path"))?
            }
        };
        let resolved = canonical_workspace(&path.to_string_lossy())?;
        approvals::approve(&resolved)?;
        Ok(Some(inspect(&resolved)))
    })
    .await
}

/// This machine's system and the engine's checks, for a problem report the person sees first.
#[tauri::command]
async fn problem_report(state: State<'_, HostState>) -> BridgeResult<Value> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || Ok(report::facts(&supervisor))).await
}

/// The starters `runrail new` offers, read from the engine so their labels and makers have one source.
#[tauri::command]
async fn app_starters(state: State<'_, HostState>) -> BridgeResult<Value> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        let mut command = supervisor.job_command(&std::env::temp_dir())?;
        command.args(["new", "--list", "--json"]);
        let ran = process::run(command, None, std::time::Duration::from_secs(30)).map_err(|message| BridgeError::new("STARTER_FAILED", message))?;
        starters::result_of(&ran.stdout)
    })
    .await
}

/// A new app from a starter: the person picks where in the system's dialog, the engine's
/// `runrail new` makes it there, and only the folder it made is approved as a project.
#[tauri::command]
async fn app_create(app: tauri::AppHandle, state: State<'_, HostState>, name: String, starter: String) -> BridgeResult<Option<Value>> {
    starters::check_request(&name, &starter)?;
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || {
        #[cfg(debug_assertions)]
        let queued = automation::picked_folder();
        #[cfg(not(debug_assertions))]
        let queued = None;
        let parent = match queued {
            Some(path) => path,
            None => {
                let Some(picked) = app.dialog().file().set_title(format!("Choose where to create {name}")).blocking_pick_folder() else {
                    return Ok(None);
                };
                picked.into_path().map_err(|_| BridgeError::new("WORKSPACE_INVALID", "selected folder is not a local path"))?
            }
        };
        let parent = canonical_workspace(&parent.to_string_lossy())?;
        let target = parent.join(&name);
        let mut command = supervisor.job_command(&parent)?;
        command.arg("new").arg(&target).args(["--starter", &starter, "--json"]);
        let ran = process::run(command, None, starters::CREATE_TIMEOUT).map_err(|message| BridgeError::new("STARTER_FAILED", message))?;
        let result = starters::result_of(&ran.stdout)?;
        if result.get("ok") != Some(&Value::Bool(true)) {
            return Ok(Some(starters::failure_of(&result)));
        }
        let made = canonical_workspace(&target.to_string_lossy())?;
        approvals::approve(&made)?;
        let warnings = result.get("warnings").cloned().unwrap_or(Value::Array(Vec::new()));
        Ok(Some(serde_json::json!({ "ok": true, "workspace": inspect(&made), "warnings": warnings })))
    })
    .await
}

/// Computer use: whether Runrail may see the screen and send input.
#[tauri::command]
async fn computer_access() -> BridgeResult<computer::Access> {
    blocking(|| Ok(computer::access())).await
}

/// Shows the system's own request for Screen Recording or Accessibility; the person answers it.
#[tauri::command]
async fn computer_request_access(kind: String) -> BridgeResult<computer::Access> {
    if kind != "screen" && kind != "accessibility" {
        return Err(BridgeError::new("CONTROL_INVALID_INPUT", "access kind is invalid"));
    }
    blocking(move || Ok(computer::request_access(&kind))).await
}

/// Opens the Privacy & Security pane where the person turns the access on.
#[tauri::command]
async fn computer_open_settings(kind: String) -> BridgeResult<()> {
    let pane = match kind.as_str() {
        "screen" => "Privacy_ScreenCapture",
        "accessibility" => "Privacy_Accessibility",
        _ => return Err(BridgeError::new("CONTROL_INVALID_INPUT", "access kind is invalid")),
    };
    blocking(move || {
        std::process::Command::new("/usr/bin/open")
            .arg(format!("x-apple.systempreferences:com.apple.preference.security?{pane}"))
            .status()
            .map_err(|_| BridgeError::new("OPEN_FAILED", "System Settings could not be opened"))
            .map(|_| ())
    })
    .await
}

#[tauri::command]
async fn computer_running_apps(app: tauri::AppHandle) -> BridgeResult<Vec<computer::RunningApp>> {
    let own = app.config().identifier.clone();
    blocking(move || Ok(computer::running_apps(&own))).await
}

#[tauri::command]
async fn computer_allowed() -> BridgeResult<Vec<computer::AllowedApp>> {
    Ok(computer::allowed())
}

/// Adds an app to the list agents may use, after the person agrees in a dialog the page cannot draw.
#[tauri::command]
async fn computer_allow(app: tauri::AppHandle, bundle_id: String) -> BridgeResult<Vec<computer::AllowedApp>> {
    blocking(move || computer::allow(&app, &bundle_id)).await
}

#[tauri::command]
async fn computer_disallow(bundle_id: String) -> BridgeResult<Vec<computer::AllowedApp>> {
    blocking(move || computer::disallow(&bundle_id)).await
}

/// One agent request, taken from its engine by the page; the answer goes back with `computer.respond`.
#[tauri::command]
async fn computer_act(app: tauri::AppHandle, action: String, params: Value) -> BridgeResult<Value> {
    let own = app.config().identifier.clone();
    blocking(move || Ok(computer::act(&own, &action, &params))).await
}

/// iOS Simulator: Xcode's tools, idb, and whether agents may use simulators.
#[tauri::command]
async fn simulator_status() -> BridgeResult<simulator::Status> {
    blocking(|| Ok(simulator::status())).await
}

#[tauri::command]
async fn simulator_devices() -> BridgeResult<Vec<simulator::Device>> {
    blocking(simulator::devices).await
}

#[tauri::command]
async fn simulator_boot(udid: String) -> BridgeResult<()> {
    blocking(move || simulator::boot(&udid)).await
}

#[tauri::command]
async fn simulator_shutdown(udid: String) -> BridgeResult<()> {
    blocking(move || simulator::shutdown(&udid)).await
}

/// Shows the device in Xcode's Simulator app.
#[tauri::command]
async fn simulator_open(udid: String) -> BridgeResult<()> {
    blocking(move || simulator::open_in_simulator(&udid)).await
}

#[tauri::command]
async fn simulator_screenshot(udid: String) -> BridgeResult<simulator::Screen> {
    blocking(move || simulator::screenshot(&udid, 1_100)).await
}

#[tauri::command]
async fn simulator_apps(udid: String) -> BridgeResult<Vec<simulator::SimApp>> {
    blocking(move || simulator::apps(&udid)).await
}

/// Installs a built app the person picks in the system's file dialog; none when they cancel.
#[tauri::command]
async fn simulator_install(app: tauri::AppHandle, udid: String) -> BridgeResult<Option<simulator::SimApp>> {
    blocking(move || simulator::install(&app, &udid)).await
}

#[tauri::command]
async fn simulator_launch(udid: String, bundle_id: String) -> BridgeResult<()> {
    blocking(move || simulator::launch(&udid, &bundle_id)).await
}

#[tauri::command]
async fn simulator_open_url(udid: String, url: String) -> BridgeResult<()> {
    blocking(move || simulator::open_url(&udid, &url)).await
}

/// A tap, swipe, text, key, or button from the panel; it needs idb.
#[tauri::command]
async fn simulator_input(udid: String, input: Value) -> BridgeResult<()> {
    let input = simulator::parse_input(&input).ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "the input is invalid"))?;
    blocking(move || simulator::input(&udid, &input)).await
}

/// Lets agents use booted simulators, once the person agrees in a dialog the page cannot draw.
#[tauri::command]
async fn simulator_agents(app: tauri::AppHandle, on: bool) -> BridgeResult<simulator::Status> {
    blocking(move || simulator::set_agents(&app, on)).await
}

/// Android emulators: the SDK's tools, and the emulators they find.
#[tauri::command]
async fn android_status() -> BridgeResult<android::Status> {
    blocking(|| Ok(android::status())).await
}

#[tauri::command]
async fn android_devices() -> BridgeResult<Vec<android::Device>> {
    blocking(android::devices).await
}

/// Starts the emulator and answers once Android has booted, with its serial.
#[tauri::command]
async fn android_boot(avd: String) -> BridgeResult<String> {
    blocking(move || android::boot(&avd)).await
}

#[tauri::command]
async fn android_shutdown(serial: String) -> BridgeResult<()> {
    blocking(move || android::shutdown(&serial)).await
}

#[tauri::command]
async fn android_screenshot(serial: String) -> BridgeResult<simulator::Screen> {
    blocking(move || android::screenshot(&serial, 1_100)).await
}

#[tauri::command]
async fn android_apps(serial: String) -> BridgeResult<Vec<android::AndroidApp>> {
    blocking(move || android::apps(&serial)).await
}

/// Installs an APK the person picks in the system's file dialog.
#[tauri::command]
async fn android_install(app: tauri::AppHandle, serial: String) -> BridgeResult<Option<android::AndroidApp>> {
    blocking(move || android::install(&app, &serial)).await
}

#[tauri::command]
async fn android_launch(serial: String, package: String) -> BridgeResult<()> {
    blocking(move || android::launch(&serial, &package)).await
}

#[tauri::command]
async fn android_open_url(serial: String, url: String) -> BridgeResult<()> {
    blocking(move || android::open_url(&serial, &url)).await
}

#[tauri::command]
async fn android_input(serial: String, input: Value) -> BridgeResult<()> {
    let input = android::parse_input(&input).ok_or_else(|| BridgeError::new("CONTROL_INVALID_INPUT", "the input is invalid"))?;
    blocking(move || android::input(&serial, &input)).await
}

/// Lets agents use running emulators, once the person agrees in a dialog the page cannot draw.
#[tauri::command]
async fn android_agents(app: tauri::AppHandle, on: bool) -> BridgeResult<android::Status> {
    blocking(move || android::set_agents(&app, on)).await
}

/// Reveals a workspace (or a relative path inside it) in the system file manager.
#[tauri::command]
async fn workspace_reveal(workspace: String, relative: Option<String>) -> BridgeResult<()> {
    blocking(move || {
        let target = workspace::contained_path(&workspace, relative.as_deref())?;
        let revealed = tauri_plugin_opener::reveal_item_in_dir(&target).is_ok();
        // A file manager without org.freedesktop.FileManager1 (and no portal) still opens the folder.
        #[cfg(target_os = "linux")]
        let revealed = revealed || open_in::open("files", target.parent().unwrap_or(&target)).is_ok();
        if revealed { Ok(()) } else { Err(BridgeError::new("OPEN_FAILED", "could not reveal the item")) }
    })
    .await
}

/// The "Open in" choices this computer has: macOS's fixed list, Windows's supported list, or what is installed on Linux.
#[tauri::command]
async fn open_in_apps() -> Vec<&'static str> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(open_in::available).await.unwrap_or_default();
    #[cfg(target_os = "windows")]
    return vec!["vscode", "cursor", "zed", "finder", "terminal"];
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    vec!["vscode", "cursor", "zed", "xcode", "finder", "terminal", "iterm", "ghostty"]
}

/// Opens a workspace path in one of a fixed set of editors. No arbitrary program or arguments.
#[tauri::command]
async fn workspace_open_in(workspace: String, relative: Option<String>, editor: String) -> BridgeResult<()> {
    blocking(move || {
        let target = workspace::contained_path(&workspace, relative.as_deref())?;
        let target = if workspace::opens_as_folder(&editor) { workspace::plain_folder(&resolve_workspace(&workspace)?, target)? } else { target };
        workspace::open_in_editor(&editor, &target)
    })
    .await
}

/// Reads a workspace image as a bounded base64 data URL for the IDE image viewer.
#[tauri::command]
async fn workspace_read_image(workspace: String, relative: String) -> BridgeResult<workspace::WorkspaceImage> {
    blocking(move || workspace::read_image(&workspace, &relative)).await
}

/// Saves a pasted or dropped image inside the workspace so the engine can attach it. Core only
/// reads attachments from inside the workspace policy root. Bytes must match the declared type.
#[tauri::command]
async fn attachment_save(workspace: String, media_type: String, data: Vec<u8>) -> BridgeResult<String> {
    blocking(move || workspace::save_attachment(&workspace, &media_type, &data)).await
}

#[tauri::command]
async fn instructions_read(workspace: String) -> BridgeResult<instructions::ProjectInstructions> {
    blocking(move || instructions::read(&workspace)).await
}

#[tauri::command]
async fn instructions_write(workspace: String, text: String) -> BridgeResult<instructions::ProjectInstructions> {
    blocking(move || instructions::write(&workspace, &text)).await
}

#[tauri::command]
async fn mcp_list(state: State<'_, HostState>) -> BridgeResult<Vec<mcp::McpServer>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || Ok(mcp::McpStore::new(&app_data).list())).await
}

/// Saves a server. A command the person has not confirmed before is shown to them in a native
/// dialog first; the renderer cannot answer it.
#[tauri::command]
async fn mcp_save(app: tauri::AppHandle, state: State<'_, HostState>, server: mcp::McpServer, previous: Option<String>) -> BridgeResult<Vec<mcp::McpServer>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || {
        mcp::McpStore::new(&app_data).save(server, previous.as_deref(), |server| {
            let threads = match &server.project {
                Some(project) => format!("each thread in {project} that runs on Runrail's own loop"),
                None => "each thread that runs on Runrail's own loop, in every project".to_string(),
            };
            let message = match &server.url {
                Some(_) => {
                    let token = server.bearer_env.as_deref().map(|name| format!("\n\nIt sends the value of {name} from your shell to this address as an access token.")).unwrap_or_default();
                    format!("Runrail will connect {threads} to this server and send it what the agent asks of its tools:\n\n{}{token}\n\nOnly add servers you trust.", server.command_line())
                }
                None => {
                    let variables = if server.env.is_empty() { String::new() } else { format!("\n\nIt also gets these variables from your shell: {}.", server.env.join(", ")) };
                    format!("Runrail will start this program for {threads}, with your user's permissions:\n\n{}{variables}\n\nOnly add servers you trust.", server.command_line())
                }
            };
            app.dialog()
                .message(message)
                .title(format!("Add MCP server \"{}\"?", server.name))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Add server".into(), "Cancel".into()))
                .blocking_show()
        })
    })
    .await
}

#[tauri::command]
async fn mcp_set_enabled(state: State<'_, HostState>, name: String, enabled: bool) -> BridgeResult<Vec<mcp::McpServer>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || mcp::McpStore::new(&app_data).set_enabled(&name, enabled)).await
}

#[tauri::command]
async fn mcp_remove(state: State<'_, HostState>, name: String) -> BridgeResult<Vec<mcp::McpServer>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || mcp::McpStore::new(&app_data).remove(&name)).await
}

/// Holds off idle sleep while the renderer says a turn is running. Returns whether it is held.
/// Starting or stopping `caffeinate` runs off the main thread, like every command below that
/// waits on a process, a lock, or the disk.
#[tauri::command]
async fn keep_awake(app: tauri::AppHandle, on: bool, display: Option<bool>) -> BridgeResult<bool> {
    blocking(move || Ok(app.state::<HostState>().keep_awake.set(on, display.unwrap_or(false)))).await
}

/// Set while a turn or a workflow, setup or eval run goes and the person asked to be asked before quitting then.
#[tauri::command]
fn quit_guard(state: State<'_, HostState>, on: bool) {
    state.quit_guard.store(on, Ordering::SeqCst);
}

/// Quits as the app menu's Quit does, for Ctrl+Q on Linux, which has no app menu.
#[tauri::command]
fn app_quit(app: tauri::AppHandle) {
    background::menu_action(&app, "quit");
}

/// Whether Runrail starts in the menu bar at login, as System Settings holds it.
#[tauri::command]
fn login_item_status(app: tauri::AppHandle) -> login::LoginItem {
    login::status(&app.config().identifier)
}

#[tauri::command]
fn login_item_set(app: tauri::AppHandle, on: bool) -> BridgeResult<login::LoginItem> {
    login::set(&app.config().identifier, on).map_err(|message| BridgeError::new("LOGIN_ITEM_FAILED", message))
}

/// The machines a project can live on over SSH.
#[tauri::command]
async fn remote_list(state: State<'_, HostState>) -> BridgeResult<Vec<remote::Remote>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || Ok(remote::RemoteStore::new(&app_data).list())).await
}

/// Saves a machine. Anything new is shown to the person in a native dialog first; the renderer
/// cannot answer it.
#[tauri::command]
async fn remote_save(app: tauri::AppHandle, state: State<'_, HostState>, id: Option<String>, host: String, engine: Option<String>) -> BridgeResult<Vec<remote::Remote>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || {
        remote::RemoteStore::new(&app_data).save(id.as_deref(), &host, engine.as_deref(), |remote| {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
            let message = format!(
                "Runrail will connect with ssh {host}, using your SSH settings and keys, and run this there for each thread in its projects:\n\n{engine} control\n\nThe agent then works on that machine with your user's permissions there. Only add machines you trust.",
                host = remote.host,
                engine = remote.engine()
            );
            app.dialog()
                .message(message)
                .title(format!("Add the remote machine \"{}\"?", remote.host))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Add machine".into(), "Cancel".into()))
                .blocking_show()
        })
    })
    .await
}

#[tauri::command]
async fn remote_remove(state: State<'_, HostState>, id: String) -> BridgeResult<Vec<remote::Remote>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || remote::RemoteStore::new(&app_data).remove(&id)).await
}

/// Reaches the machine, asks its engine for its version, and looks at a folder there.
#[tauri::command]
async fn remote_check(state: State<'_, HostState>, id: String, folder: Option<String>) -> BridgeResult<remote::RemoteCheck> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || {
        let remote = remote::RemoteStore::new(&app_data).get(&id)?;
        remote::check(&remote, folder.as_deref())
    })
    .await
}

/// Lists active SSH dev-server port forwards, optionally filtered by remote machine id.
#[tauri::command]
async fn remote_forward_list(state: State<'_, HostState>, remote_id: Option<String>) -> BridgeResult<Vec<remote::PortForward>> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.remote_forwards(remote_id.as_deref())).await
}

/// Forwards a remote loopback port to this computer over an active remote thread's SSH connection.
#[tauri::command]
async fn remote_forward_add(state: State<'_, HostState>, remote_id: String, remote_port: u16, local_port: Option<u16>, engine_id: Option<String>) -> BridgeResult<remote::PortForward> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.remote_forward_add(&remote_id, remote_port, local_port, engine_id.as_deref())).await
}

/// Cancels and removes an active SSH dev-server port forward.
#[tauri::command]
async fn remote_forward_remove(state: State<'_, HostState>, id: String) -> BridgeResult<()> {
    let supervisor = Arc::clone(&state.supervisor);
    blocking(move || supervisor.remote_forward_remove(&id)).await
}

/// The host aliases in ~/.ssh/config, offered when adding a machine.
#[tauri::command]
async fn ssh_hosts() -> BridgeResult<Vec<String>> {
    let Ok(home) = home_dir() else { return Ok(Vec::new()) };
    blocking(move || Ok(remote::ssh_config_hosts(&home))).await
}

/// Phone access: whether the server for paired phones runs, and which are paired.
#[tauri::command]
fn phone_status(phone: State<'_, Arc<phone::Phone>>) -> phone::PhoneStatus {
    phone.status()
}

#[tauri::command]
async fn phone_set(phone: State<'_, Arc<phone::Phone>>, on: bool) -> BridgeResult<phone::PhoneStatus> {
    let phone = Arc::clone(&phone);
    blocking(move || phone.set(on)).await
}

/// A one-time code for pairing a phone.
#[tauri::command]
fn phone_pair(phone: State<'_, Arc<phone::Phone>>) -> BridgeResult<phone::PhoneStatus> {
    phone.pair()
}

#[tauri::command]
fn phone_forget(phone: State<'_, Arc<phone::Phone>>, id: String) -> BridgeResult<phone::PhoneStatus> {
    phone.forget(&id)
}

/// The page's answer to a paired phone's call.
#[tauri::command]
fn phone_answer(phone: State<'_, Arc<phone::Phone>>, id: u64, ok: bool, body: Value) {
    phone.answer(id, ok, body);
}

/// A thread's read-only link on the tailnet, made the first time it is asked for.
#[tauri::command]
fn phone_share_thread(phone: State<'_, Arc<phone::Phone>>, thread_id: String, title: String) -> BridgeResult<phone::Share> {
    phone.share_thread(&thread_id, &title)
}

/// Publishes a copy of a folder the person picks here as a read-only page on the tailnet, after
/// saying what it holds. None when they cancel.
#[tauri::command]
async fn phone_publish(app: tauri::AppHandle, phone: State<'_, Arc<phone::Phone>>) -> BridgeResult<Option<phone::Share>> {
    let phone = Arc::clone(&phone);
    blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
        if !phone.status().running {
            return Err(BridgeError::new("PHONE_OFF", "Turn on phone access first."));
        }
        let Some(picked) = app.dialog().file().set_title("Choose a folder to publish").blocking_pick_folder() else { return Ok(None) };
        let root = picked.into_path().map_err(|_| BridgeError::new("PAGE_UNREADABLE", "That folder cannot be published."))?;
        let plan = pages::plan(&root)?;
        let name = root.file_name().and_then(|name| name.to_str()).unwrap_or("page").to_string();
        let message = format!(
            "Runrail will copy {files} files ({size:.1} MB) from \"{name}\" and serve the copy read-only on your tailnet. Anyone on your tailnet with the link can open it until you unpublish it in Settings. Hidden files and folders and node_modules are left out, and later changes to the folder are not published.",
            files = plan.files.len(),
            size = plan.bytes as f64 / (1024.0 * 1024.0)
        );
        let publish = app
            .dialog()
            .message(message)
            .title(format!("Publish \"{name}\"?"))
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::OkCancelCustom("Publish".into(), "Cancel".into()))
            .blocking_show();
        if !publish {
            return Ok(None);
        }
        phone.publish(&root, &plan, &name).map(Some)
    })
    .await
}

/// Revokes a thread link or unpublishes a page.
#[tauri::command]
fn phone_unshare(phone: State<'_, Arc<phone::Phone>>, id: String) -> BridgeResult<phone::PhoneStatus> {
    phone.unshare(&id)
}

/// A new webhook link for a workflow, replacing its old one; the secret is returned once.
#[tauri::command]
fn phone_hook_create(phone: State<'_, Arc<phone::Phone>>, project_id: String, workflow_id: String) -> BridgeResult<phone::NewHook> {
    phone.hook_create(&project_id, &workflow_id)
}

#[tauri::command]
fn phone_hook_remove(phone: State<'_, Arc<phone::Phone>>, id: String) -> BridgeResult<phone::PhoneStatus> {
    phone.hook_remove(&id)
}

#[tauri::command]
fn quick_status(quick: State<'_, Arc<quick::Quick>>) -> quick::QuickStatus {
    quick.status()
}

/// Turns quick chat's shortcut on or off, or changes it.
#[tauri::command]
fn quick_set(app: tauri::AppHandle, quick: State<'_, Arc<quick::Quick>>, enabled: bool, shortcut: String) -> BridgeResult<quick::QuickStatus> {
    quick.set(&app, enabled, &shortcut)
}

/// What the quick window shows about the window that was in front, without its picture.
#[tauri::command]
fn quick_context(quick: State<'_, Arc<quick::Quick>>) -> quick::QuickContext {
    quick.context()
}

#[tauri::command]
async fn quick_theme(state: State<'_, HostState>) -> BridgeResult<quick::QuickTheme> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || Ok(quick::theme(&app_data))).await
}

#[tauri::command]
async fn quick_submit(app: tauri::AppHandle, quick: State<'_, Arc<quick::Quick>>, text: String, include_window: bool) -> BridgeResult<()> {
    let quick = Arc::clone(&quick);
    blocking(move || quick.submit(&app, &text, include_window)).await
}

#[tauri::command]
fn quick_hide(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(quick::LABEL) {
        let _ = window.hide();
    }
}

/// A paired phone's notifications: its Web Push subscription and page origin, or none.
#[tauri::command]
fn phone_set_push(phone: State<'_, Arc<phone::Phone>>, device: String, push: Option<Value>) -> BridgeResult<()> {
    phone.set_push(&device, push)
}

/// The phones that asked for notifications, for the page to send to through the system engine.
#[tauri::command]
fn phone_push_targets(phone: State<'_, Arc<phone::Phone>>) -> Vec<phone::PushTarget> {
    phone.push_targets()
}

/// The person's own Tailscale, as phone access needs it.
#[tauri::command]
async fn tailscale_status(phone: State<'_, Arc<phone::Phone>>) -> BridgeResult<tailscale::Tailscale> {
    let port = phone.status().port;
    let phone = Arc::clone(&phone);
    blocking(move || {
        let status = tailscale::status(port);
        phone.note_tailnet(status.name.as_deref());
        Ok(status)
    })
    .await
}

/// Shares phone access on the tailnet with `tailscale serve`, after the person says yes here, or
/// stops sharing it.
#[tauri::command]
async fn tailscale_serve(app: tauri::AppHandle, phone: State<'_, Arc<phone::Phone>>, on: bool) -> BridgeResult<tailscale::Tailscale> {
    let status = phone.status();
    if on && !status.running {
        return Err(BridgeError::new("PHONE_OFF", "Turn on phone access first."));
    }
    let port = status.port;
    let phone = Arc::clone(&phone);
    blocking(move || {
        if on {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
            let command = format!("tailscale {}", tailscale::serve_args(port, true).join(" "));
            let message = format!(
                "Runrail will run:\n\n{command}\n\nDevices on your tailnet can then open Runrail's phone page on this {computer}, port {https}. Only phones you pair here can see or do anything. Tailscale keeps this until you stop sharing here.",
                computer = if cfg!(target_os = "macos") { "Mac" } else { "computer" },
                https = tailscale::HTTPS_PORT
            );
            let shared = app
                .dialog()
                .message(message)
                .title("Share Runrail on your tailnet?")
                .kind(MessageDialogKind::Info)
                .buttons(MessageDialogButtons::OkCancelCustom("Share".into(), "Cancel".into()))
                .blocking_show();
            if !shared {
                return Err(BridgeError::new("TAILSCALE_DECLINED", "Not shared."));
            }
        }
        let served = tailscale::serve(port, on)?;
        phone.note_tailnet(served.name.as_deref());
        Ok(served)
    })
    .await
}

/// Whether the helper that opens Runrail when work is due after Quit is on.
#[tauri::command]
async fn wake_service_status(app: tauri::AppHandle) -> BridgeResult<wake::WakeService> {
    let identifier = app.config().identifier.clone();
    let Ok(home) = home_dir() else { return Ok(wake::WakeService::Unavailable) };
    blocking(move || Ok(wake::status(&identifier, &home))).await
}

#[tauri::command]
async fn wake_service_set(app: tauri::AppHandle, on: bool) -> BridgeResult<wake::WakeService> {
    let identifier = app.config().identifier.clone();
    let home = home_dir().map_err(|_| BridgeError::new("WAKE_SERVICE_FAILED", "the home folder is unknown"))?;
    blocking(move || wake::set(&identifier, &home, on).map_err(|message| BridgeError::new("WAKE_SERVICE_FAILED", message))).await
}

/// Whether the wake service opened this launch, to run what is due and quit when done.
#[tauri::command]
fn launch_woken() -> bool {
    wake::woken()
}

/// Why the app stays in the menu bar when its window closes, and what its menu says.
#[tauri::command]
fn background_hold(app: tauri::AppHandle, state: State<'_, HostState>, reasons: Vec<String>, lines: Option<Vec<String>>) {
    background::hold(&app, &state.background, reasons, lines);
}

/// Asks whether to quit while turns or runs go, off the event loop. Quitting clears the guard first, so
/// the exit that follows is not stopped again.
fn confirm_quit(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let quit = app
            .dialog()
            .message("Quitting stops running threads and workflow, setup and eval runs. You can continue a stopped thread later; workflows that start by themselves wait until Runrail is open again.")
            .title("Runrail is still working")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Keep running".into()))
            .blocking_show();
        if quit {
            if let Some(state) = app.try_state::<HostState>() {
                state.quit_guard.store(false, Ordering::SeqCst);
            }
            app.exit(0);
        }
    });
}

#[tauri::command]
async fn notify_status() -> notify::Status {
    tauri::async_runtime::spawn_blocking(notify::status).await.unwrap_or(notify::Status { available: false, permission: notify::Permission::Unknown })
}

/// Shows macOS's own prompt the first time; later calls return the person's answer.
#[tauri::command]
async fn notify_request() -> notify::Status {
    tauri::async_runtime::spawn_blocking(notify::request).await.unwrap_or(notify::Status { available: false, permission: notify::Permission::Unknown })
}

#[tauri::command]
fn notify_send(note: notify::Note) -> BridgeResult<()> {
    notify::send(&note)
}

#[tauri::command]
fn notify_clear(thread_id: String) -> BridgeResult<()> {
    notify::clear(&thread_id)
}

#[tauri::command]
fn notify_take_opened() -> Option<String> {
    notify::take_opened()
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn voice_unavailable() -> BridgeError {
    BridgeError::new("VOICE_UNAVAILABLE", "voice input on the host needs macOS, Linux, or Windows")
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn voice_emit(app: &tauri::AppHandle) -> voice::Emit {
    let handle = app.clone();
    Arc::new(move |name, payload| {
        let _ = handle.emit(name, payload);
    })
}

#[tauri::command]
async fn voice_devices() -> BridgeResult<Value> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    return blocking(|| serde_json::to_value(voice::devices()).map_err(|_| BridgeError::new("VOICE_FAILED", "could not list microphones"))).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    Err(voice_unavailable())
}

#[tauri::command]
async fn voice_models(state: State<'_, HostState>) -> BridgeResult<Value> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let app_data = state.supervisor.app_data().to_path_buf();
        blocking(move || serde_json::to_value(voice::models::list(&app_data)).map_err(|_| BridgeError::new("VOICE_FAILED", "could not list models"))).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = state;
        Err(voice_unavailable())
    }
}

/// Starts a download of one model from the fixed list; progress comes as `voice:model` events.
#[tauri::command]
async fn voice_model_download(app: tauri::AppHandle, state: State<'_, HostState>, id: String) -> BridgeResult<()> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let app_data = state.supervisor.app_data().to_path_buf();
        let emit = voice_emit(&app);
        return blocking(move || voice::models::download(&app_data, &id, emit)).await;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, state, id);
        Err(voice_unavailable())
    }
}

#[tauri::command]
async fn voice_model_cancel(id: String) {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    let _ = tauri::async_runtime::spawn_blocking(move || voice::models::cancel(&id)).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = id;
}

#[tauri::command]
async fn voice_model_remove(state: State<'_, HostState>, id: String) -> BridgeResult<Value> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let app_data = state.supervisor.app_data().to_path_buf();
        blocking(move || voice::models::remove(&app_data, &id).and_then(|()| serde_json::to_value(voice::models::list(&app_data)).map_err(|_| BridgeError::new("VOICE_FAILED", "could not list models")))).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (state, id);
        Err(voice_unavailable())
    }
}

/// Starts listening; returns the session id once the microphone and recognizer run.
#[tauri::command]
async fn voice_start(app: tauri::AppHandle, state: State<'_, HostState>, input: Value) -> BridgeResult<u64> {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        let input: voice::ListenInput = serde_json::from_value(input).map_err(|_| BridgeError::new("VOICE_INVALID", "listening request is invalid"))?;
        let app_data = state.supervisor.app_data().to_path_buf();
        let emit = voice_emit(&app);
        return blocking(move || voice::start(&app_data, input, emit)).await;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, state, input);
        Err(voice_unavailable())
    }
}

#[tauri::command]
fn voice_stop(session: u64) {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    voice::stop(session);
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = session;
}

#[tauri::command]
fn voice_cancel(session: u64) {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    voice::cancel(session);
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = session;
}

fn quit_guarded(app: &tauri::AppHandle) -> bool {
    app.try_state::<HostState>().is_some_and(|state| state.quit_guard.load(Ordering::SeqCst))
}

#[tauri::command]
async fn shells_list() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(shells::list).await.unwrap_or_default()
}

/// Opens the system's folder dialog and copies the chosen skill into the project. `None` when the
/// person closes the dialog.
#[tauri::command]
async fn skill_import(app: tauri::AppHandle, workspace: String) -> BridgeResult<Option<skills::ImportedSkill>> {
    blocking(move || {
        resolve_workspace(&workspace)?;
        let Some(picked) = app.dialog().file().set_title("Choose a skill folder").blocking_pick_folder() else {
            return Ok(None);
        };
        let source = picked.into_path().map_err(|_| BridgeError::new("SKILL_INVALID", "choose a folder on this computer"))?;
        skills::import(&workspace, &source).map(Some)
    })
    .await
}

fn home_dir() -> BridgeResult<PathBuf> {
    platform::home_dir().ok_or_else(|| BridgeError::new("IMPORT_UNAVAILABLE", "the home folder is unknown"))
}

/// What Claude Code, Codex, and the other tools on this Mac are set up with. Reads only.
#[tauri::command]
async fn other_tools_scan(workspace: Option<String>) -> BridgeResult<other_tools::OtherTools> {
    blocking(move || other_tools::scan(&home_dir()?, workspace.as_deref())).await
}

/// Copies a skill the scan found into the project. Any other folder is refused.
#[tauri::command]
async fn other_skill_import(workspace: String, path: String) -> BridgeResult<skills::ImportedSkill> {
    blocking(move || {
        let source = other_tools::known_skill(&home_dir()?, &path).ok_or_else(|| BridgeError::new("SKILL_INVALID", "that folder is not one of the skills found"))?;
        skills::import(&workspace, &source)
    })
    .await
}

/// Copies a subagent the scan found into the project's `.claude/agents`. Any other file is refused.
#[tauri::command]
async fn other_agent_import(workspace: String, path: String) -> BridgeResult<Vec<agents::AgentDefinition>> {
    blocking(move || {
        let source = other_tools::known_agent(&home_dir()?, &path).ok_or_else(|| BridgeError::new("AGENT_INVALID", "that file is not one of the subagents found"))?;
        agents::import(&workspace, &source)
    })
    .await
}

/// Adds servers found in other tools, after one native confirmation that spells out each one.
#[tauri::command]
async fn mcp_import(app: tauri::AppHandle, state: State<'_, HostState>, servers: Vec<mcp::McpServer>) -> BridgeResult<Vec<mcp::McpServer>> {
    if servers.len() > mcp::MAX_SERVERS {
        return Err(BridgeError::new("MCP_INVALID", "at most 16 MCP servers"));
    }
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || {
        mcp::McpStore::new(&app_data).save_many(servers, |added| {
            let lines = added
                .iter()
                .map(|server| {
                    let place = server.project.as_deref().map(|project| format!(" (only in {project})")).unwrap_or_default();
                    let extra = match (&server.url, server.bearer_env.as_deref()) {
                        (Some(_), Some(name)) => format!(", sending {name} from your shell as its access token"),
                        (None, _) if !server.env.is_empty() => format!(", with {} from your shell", server.env.join(", ")),
                        _ => String::new(),
                    };
                    format!("• {}: {}{extra}{place}", server.name, server.command_line())
                })
                .collect::<Vec<_>>()
                .join("\n");
            let message = format!("Runrail will start these programs, or connect to these addresses, for threads on its own loop, with your user's permissions:\n\n{lines}\n\nOnly add servers you trust.");
            app.dialog()
                .message(message)
                .title(if added.len() == 1 { format!("Add MCP server \"{}\"?", added[0].name) } else { format!("Add {} MCP servers?", added.len()) })
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(if added.len() == 1 { "Add server".into() } else { "Add servers".into() }, "Cancel".into()))
                .blocking_show()
        })
    })
    .await
}

#[tauri::command]
async fn agents_list(workspace: String) -> BridgeResult<Vec<agents::AgentDefinition>> {
    blocking(move || agents::list(&workspace)).await
}

#[tauri::command]
async fn agent_save(workspace: String, agent: agents::AgentDefinition, previous: Option<String>) -> BridgeResult<Vec<agents::AgentDefinition>> {
    blocking(move || agents::save(&workspace, agent, previous.as_deref())).await
}

#[tauri::command]
async fn agent_remove(workspace: String, name: String) -> BridgeResult<Vec<agents::AgentDefinition>> {
    blocking(move || agents::remove(&workspace, &name)).await
}

#[tauri::command]
async fn state_load(state: State<'_, HostState>) -> BridgeResult<Option<Value>> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || store::load(&app_data)).await
}

/// The page saved its state after `app:quitting`; the exit waiting for it goes ahead.
#[tauri::command]
fn state_flushed(state: State<'_, HostState>) {
    state.saved_for_exit.store(true, Ordering::SeqCst);
}

/// True while the page is still saving for this exit: the exit is held, and made again once the
/// page answers or the wait runs out.
fn save_before_exit(app: &tauri::AppHandle, code: i32) -> bool {
    let Some(state) = app.try_state::<HostState>() else { return false };
    if state.saved_for_exit.load(Ordering::SeqCst) || app.get_window("main").is_none() {
        return false;
    }
    if !state.asked_to_save.swap(true, Ordering::SeqCst) {
        let _ = app.emit("app:quitting", ());
        let app = app.clone();
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + SAVE_ON_EXIT_WAIT;
            while std::time::Instant::now() < deadline && !app.state::<HostState>().saved_for_exit.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            app.state::<HostState>().saved_for_exit.store(true, Ordering::SeqCst);
            app.exit(code);
        });
    }
    true
}

#[tauri::command]
async fn state_save(state: State<'_, HostState>, value: Value) -> BridgeResult<()> {
    let app_data = state.supervisor.app_data().to_path_buf();
    blocking(move || store::save(&app_data, &value)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostInfo {
    version: String,
    platform: &'static str,
    terminal: bool,
    updates: bool,
    /// Where keys are kept: `keychain` or `file`. The UI says so when it is a file.
    credential_store: &'static str,
    /// Whether the host can read a key from the clipboard on this system.
    clipboard_secrets: bool,
}

#[tauri::command]
fn host_info(app: tauri::AppHandle, state: State<'_, HostState>) -> HostInfo {
    HostInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
        terminal: cfg!(any(unix, windows)),
        updates: update::enabled(),
        credential_store: state.supervisor.credentials().vault.flag(),
        clipboard_secrets: connections::CLIPBOARD_SECRETS,
    }
}

/// The renderer calls this once its saved state is loaded; the host keeps the first answer.
#[tauri::command]
fn startup_ready(state: State<'_, HostState>) -> Option<startup::StartupTiming> {
    state.startup.ready()
}

#[tauri::command]
async fn preview_file(app: tauri::AppHandle, tab: String, workspace: String, path: String) -> BridgeResult<Option<String>> {
    blocking(move || {
        let previews = app.state::<preview::Previews>();
        previews.files.prepare(&tab, &workspace, &path, |target| {
            let title = "Preview a file outside the project?";
            let message = format!("{}\n\nAllow Runrail to preview just this file once? This won't give the agent or project access to the folder.", target.display());
            #[cfg(debug_assertions)]
            if let Some(answer) = automation::dialog_answer(title, &message) {
                return answer;
            }
            app.dialog()
                .message(message)
                .title(title)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Allow once".into(), "Cancel".into()))
                .blocking_show()
        })
    }).await
}

#[tauri::command]
async fn preview_open(app: tauri::AppHandle, tab: String, url: String, bounds: preview::Bounds, hidden: Option<bool>, project: Option<String>) -> BridgeResult<preview::Opened> {
    blocking(move || app.state::<preview::Previews>().open(&app, &tab, &url, bounds, hidden == Some(true), project.as_deref())).await
}

#[tauri::command]
async fn custom_screen_open(app: tauri::AppHandle, webview: tauri::Webview, source: custom_screen::Source, bounds: preview::Bounds) -> BridgeResult<()> {
    if webview.label() != "main" {
        return Err(BridgeError::new("CUSTOM_SCREEN_REFUSED", "only Runrail can open the custom screen").with_status(403));
    }
    blocking(move || app.state::<custom_screen::CustomScreen>().open(&app, source, bounds)).await
}

#[tauri::command]
fn custom_screen_bounds(app: tauri::AppHandle, webview: tauri::Webview, bounds: Option<preview::Bounds>) -> BridgeResult<()> {
    if webview.label() != "main" {
        return Err(BridgeError::new("CUSTOM_SCREEN_REFUSED", "only Runrail can position the custom screen").with_status(403));
    }
    app.state::<custom_screen::CustomScreen>().bounds(&app, bounds)
}

#[tauri::command]
fn custom_screen_close(app: tauri::AppHandle, webview: tauri::Webview) -> BridgeResult<()> {
    if webview.label() != "main" {
        return Err(BridgeError::new("CUSTOM_SCREEN_REFUSED", "only Runrail can close the custom screen").with_status(403));
    }
    app.state::<custom_screen::CustomScreen>().close(&app);
    Ok(())
}

#[tauri::command]
async fn custom_screen_request(app: tauri::AppHandle, webview: tauri::Webview, method: String, args: Value) -> BridgeResult<Value> {
    custom_screen::request(app, webview, method, args).await
}

#[tauri::command]
fn custom_screen_reply(app: tauri::AppHandle, webview: tauri::Webview, id: String, response: Value) -> BridgeResult<()> {
    if webview.label() != "main" {
        return Err(BridgeError::new("CUSTOM_SCREEN_REFUSED", "only Runrail can answer custom screen requests").with_status(403));
    }
    app.state::<custom_screen::CustomScreen>().reply(&id, response)
}

/// Whether a project has browser sign-ins saved.
#[tauri::command]
async fn sign_ins_saved(project: String) -> BridgeResult<bool> {
    blocking(move || sign_ins::saved(&project)).await
}

/// Whether browser sign-ins can be saved on this system, or why not.
#[tauri::command]
async fn sign_ins_support() -> SignInsSupport {
    tauri::async_runtime::spawn_blocking(|| match sign_ins::support() {
        Ok(()) => SignInsSupport { available: true, reason: None },
        Err(reason) => SignInsSupport { available: false, reason: Some(reason) },
    })
    .await
    .unwrap_or(SignInsSupport { available: false, reason: None })
}

#[derive(Serialize)]
struct SignInsSupport {
    available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

/// Forgets a project's saved browser sign-ins and stops saving them.
#[tauri::command]
async fn sign_ins_forget(app: tauri::AppHandle, project: String) -> BridgeResult<()> {
    blocking(move || app.state::<preview::Previews>().forget_sign_ins(&project)).await
}

/// One of the fixed page actions the agent may take when the person lets it use the browser.
#[tauri::command]
async fn preview_script(app: tauri::AppHandle, tab: String, script: preview_agent::Script, any_site: Option<bool>) -> BridgeResult<preview_agent::Answer> {
    blocking(move || {
        let source = preview_agent::script_source(&script)?;
        let webview = app.state::<preview::Previews>().loaded(&app, &tab, any_site == Some(true))?;
        preview_agent::run(&webview, source)
    })
    .await
}

/// The agent's own script. The person is asked every time, in a dialog the renderer cannot answer.
#[tauri::command]
async fn preview_eval(app: tauri::AppHandle, tab: String, expression: String, any_site: Option<bool>) -> BridgeResult<preview_agent::Answer> {
    blocking(move || {
        let source = preview_agent::eval_source(&expression)?;
        let previews = app.state::<preview::Previews>();
        let webview = previews.loaded(&app, &tab, any_site == Some(true))?;
        let page = previews.current(&app, &tab)?;
        let _asking = previews.asking.try_lock().map_err(|_| BridgeError::new("PREVIEW_BUSY", "another script is waiting for an answer").with_status(409))?;
        // The person approves exactly what runs: a script too long to show whole is not offered.
        if expression.chars().count() > MAX_SHOWN_SCRIPT {
            return Err(BridgeError::new("PREVIEW_SCRIPT_TOO_LONG", "The script is too long to show for approval; ask for a shorter one.").with_status(413));
        }
        let shown = connections::visible_text(&expression);
        let host = page.host_str().unwrap_or("this page").to_string();
        let message = format!("The agent wants to run this script in {host}:\n\n{shown}\n\nA script can read and change anything on the page, including what you typed into it.");
        #[cfg(debug_assertions)]
        let queued = automation::dialog_answer("Run the agent's script?", &message);
        #[cfg(not(debug_assertions))]
        let queued = None;
        let allowed = queued.unwrap_or_else(|| {
            app.dialog()
                .message(message)
                .title("Run the agent's script?")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Run script".into(), "Don't run".into()))
                .blocking_show()
        });
        if !allowed {
            return Err(BridgeError::new("PREVIEW_DENIED", "The person declined to run the script.").with_status(403));
        }
        // The page may have moved on while the dialog was open; the consent was for the site it named.
        if previews.current(&app, &tab)?.origin() != page.origin() {
            return Err(BridgeError::new("PREVIEW_NAVIGATED", "The page went to another site while you were asked; the script did not run.").with_status(409));
        }
        preview_agent::run(&webview, source)
    })
    .await
}

const MAX_SHOWN_SCRIPT: usize = 4_000;

/// What the page shows, as WebKit draws it, at most 1600 pixels wide.
#[tauri::command]
async fn preview_screenshot(app: tauri::AppHandle, tab: String, any_site: Option<bool>, width: Option<f64>) -> BridgeResult<preview_agent::Picture> {
    // An artboard shows a page scaled down; its picture is taken at the width the page lays out at.
    if width.is_some_and(|width| !preview::valid_artboard_width(width)) {
        return Err(BridgeError::new("CONTROL_INVALID_INPUT", "screenshot width is invalid"));
    }
    blocking(move || {
        let webview = app.state::<preview::Previews>().loaded(&app, &tab, any_site == Some(true))?;
        let scale = webview.window().scale_factor().unwrap_or(1.0).max(1.0);
        let wide = webview.size().map(|size| f64::from(size.width) / scale).unwrap_or(800.0);
        preview_agent::screenshot(&webview, width.unwrap_or_else(|| wide.min(1600.0 / scale).max(1.0)))
    })
    .await
}

#[tauri::command]
async fn preview_zoom(app: tauri::AppHandle, tab: String, scale: f64) -> BridgeResult<()> {
    app.state::<preview::Previews>().zoom(&app, &tab, scale)
}

#[tauri::command]
async fn preview_bounds(app: tauri::AppHandle, tab: String, bounds: Option<preview::Bounds>) -> BridgeResult<()> {
    app.state::<preview::Previews>().bounds(&app, &tab, bounds)
}

#[tauri::command]
async fn preview_action(app: tauri::AppHandle, tab: String, action: preview::Action) -> BridgeResult<()> {
    app.state::<preview::Previews>().action(&app, &tab, action)
}

#[tauri::command]
async fn preview_external(app: tauri::AppHandle, tab: String) -> BridgeResult<()> {
    let url = app.state::<preview::Previews>().current(&app, &tab)?;
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|_| BridgeError::new("PREVIEW_FAILED", "the default browser could not be opened"))
}

#[tauri::command]
async fn preview_close(app: tauri::AppHandle, tab: String) -> BridgeResult<()> {
    app.state::<preview::Previews>().close(&app, &tab)
}

/// The renderer's open browser tabs, after a restore or a deleted thread; others are closed.
#[tauri::command]
async fn preview_retain(app: tauri::AppHandle, tabs: Vec<String>) -> BridgeResult<()> {
    if tabs.len() > 512 {
        return Err(BridgeError::new("PREVIEW_INVALID_INPUT", "too many preview tabs").with_status(400));
    }
    app.state::<preview::Previews>().retain(&app, &tabs);
    Ok(())
}

#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> BridgeResult<update::UpdateStatus> {
    update::check(&app).await
}

#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> BridgeResult<()> {
    update::install(&app).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]

#[tauri::command]
async fn fcg_status(
    state: State<'_, Arc<fcg::FcgPool>>,
    root: String,
) -> BridgeResult<fcg::FcgStatusResponse> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || pool.status(&root))
        .await
        .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg status task failed"))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FcgFindRequest {
    root: String,
    query: String,
    kind: Option<String>,
    path_prefix: Option<String>,
    compact: Option<bool>,
    exact: Option<bool>,
    max_tokens: Option<u32>,
}

#[tauri::command]
async fn fcg_find(
    state: State<'_, Arc<fcg::FcgPool>>,
    req: FcgFindRequest,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_text(&req.query, "query", 512)?;
        fcg::validate_optional_flag(req.kind.as_deref(), "kind", 64)?;
        if let Some(p) = req.path_prefix.as_deref() {
            let canonical = fcg::FcgPool::canonical_root(&req.root)?;
            fcg::validate_relative_path(&canonical, p)?;
        }
        let mut args = serde_json::json!({ "query": req.query, "json": true });
        if let Some(k) = req.kind {
            args["kind"] = Value::String(k);
        }
        if let Some(p) = req.path_prefix {
            args["pathPrefix"] = Value::String(p);
        }
        if req.compact == Some(true) {
            args["compact"] = Value::Bool(true);
        }
        if req.exact == Some(true) {
            args["exact"] = Value::Bool(true);
        }
        if let Some(m) = req.max_tokens {
            args["maxTokens"] = Value::from(m.min(4000));
        }
        pool.call_tool(&req.root, "fcg_find", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg find task failed"))?
}

#[tauri::command]
async fn fcg_outline(
    state: State<'_, Arc<fcg::FcgPool>>,
    root: String,
    paths: Vec<String>,
    depth: Option<u8>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgPool::canonical_root(&root)?;
        fcg::validate_paths(&canonical, &paths)?;
        pool.outline(&root, &paths, depth, max_tokens)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg outline task failed"))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FcgExploreRequest {
    root: String,
    query: String,
    path_prefix: Option<String>,
    max_entries: Option<u8>,
    hops: Option<u8>,
    include_tests: Option<bool>,
    max_tokens: Option<u32>,
}

#[tauri::command]
async fn fcg_explore(
    state: State<'_, Arc<fcg::FcgPool>>,
    req: FcgExploreRequest,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_text(&req.query, "query", 512)?;
        if let Some(p) = req.path_prefix.as_deref() {
            let canonical = fcg::FcgPool::canonical_root(&req.root)?;
            fcg::validate_relative_path(&canonical, p)?;
        }
        let mut args = serde_json::json!({ "query": req.query, "json": true });
        if let Some(p) = req.path_prefix {
            args["pathPrefix"] = Value::String(p);
        }
        if let Some(e) = req.max_entries {
            args["maxEntries"] = Value::from(e.clamp(1, 8));
        }
        if let Some(h) = req.hops {
            args["hops"] = Value::from(h.clamp(1, 3));
        }
        if let Some(t) = req.include_tests {
            args["includeTests"] = Value::Bool(t);
        }
        if let Some(m) = req.max_tokens {
            args["maxTokens"] = Value::from(m.min(16000));
        }
        pool.call_tool(&req.root, "fcg_explore", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg explore task failed"))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FcgImpactRequest {
    root: String,
    target: String,
    direction: Option<String>,
    hops: Option<u8>,
    include_tests: Option<bool>,
    bundle: Option<bool>,
    max_tokens: Option<u32>,
}

#[tauri::command]
async fn fcg_impact(
    state: State<'_, Arc<fcg::FcgPool>>,
    req: FcgImpactRequest,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_text(&req.target, "target", 512)?;
        if let Some(d) = req.direction.as_deref() {
            if !matches!(d, "callers" | "callees" | "both") {
                return Err(BridgeError::new(
                    "FCG_INVALID_INPUT",
                    "direction must be callers, callees, or both",
                ));
            }
        }
        let mut args = serde_json::json!({ "target": req.target, "json": true });
        if let Some(d) = req.direction {
            args["direction"] = Value::String(d);
        }
        if let Some(h) = req.hops {
            args["hops"] = Value::from(h.clamp(1, 4));
        }
        if let Some(t) = req.include_tests {
            args["includeTests"] = Value::Bool(t);
        }
        if req.bundle == Some(true) {
            args["bundle"] = Value::Bool(true);
        }
        if let Some(m) = req.max_tokens {
            args["maxTokens"] = Value::from(m.min(4000));
        }
        pool.call_tool(&req.root, "fcg_impact", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg impact task failed"))?
}

#[tauri::command]
async fn fcg_trace(
    root: String,
    from_symbol: String,
    to_symbol: String,
    max_hops: Option<u8>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_text(&from_symbol, "from_symbol", 512)?;
        fcg::validate_text(&to_symbol, "to_symbol", 512)?;
        let mut args = vec!["trace".into(), "--no-sync".into(), "--json".into()];
        if let Some(h) = max_hops {
            args.push("--max-hops".into());
            args.push(h.clamp(1, 16).to_string());
        }
        args.push("--".into());
        args.push(from_symbol);
        args.push(to_symbol);
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg trace task failed"))?
}

#[tauri::command]
async fn fcg_diff(
    root: String,
    paths: Option<Vec<String>>,
    git_ref: Option<String>,
    context: Option<u8>,
    summary: Option<bool>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_optional_flag(git_ref.as_deref(), "git_ref", 256)?;
        let canonical = fcg::FcgPool::canonical_root(&root)?;
        let mut args = vec!["diff".into(), "--no-sync".into(), "--json".into()];
        if let Some(r) = git_ref {
            args.push("--ref".into());
            args.push(r);
        }
        if let Some(c) = context {
            args.push("--context".into());
            args.push(c.min(10).to_string());
        }
        if summary == Some(true) {
            args.push("--summary".into());
        }
        if let Some(m) = max_tokens {
            args.push("--max-tokens".into());
            args.push(m.min(16000).to_string());
        }
        if let Some(list) = paths {
            fcg::validate_paths(&canonical, &list)?;
            if !list.is_empty() {
                args.push("--".into());
                args.extend(list);
            }
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg diff task failed"))?
}

#[tauri::command]
async fn fcg_review(
    root: String,
    git_ref: Option<String>,
    hops: Option<u8>,
    markdown: Option<bool>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_optional_flag(git_ref.as_deref(), "git_ref", 256)?;
        let mut args = vec!["review".into(), "--no-sync".into(), "--json".into()];
        if let Some(h) = hops {
            args.push("--hops".into());
            args.push(h.clamp(1, 8).to_string());
        }
        if markdown == Some(true) {
            args.push("--markdown".into());
        }
        if let Some(r) = git_ref {
            args.push("--".into());
            args.push(r);
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg review task failed"))?
}

#[tauri::command]
async fn fcg_refs(
    root: String,
    target: String,
    path_prefix: Option<String>,
    access: Option<String>,
    limit: Option<u32>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        fcg::validate_text(&target, "target", 512)?;
        if let Some(p) = path_prefix.as_deref() {
            let canonical = fcg::FcgPool::canonical_root(&root)?;
            fcg::validate_relative_path(&canonical, p)?;
        }
        if let Some(a) = access.as_deref() {
            if !matches!(a, "all" | "write" | "read" | "decl") {
                return Err(BridgeError::new(
                    "FCG_INVALID_INPUT",
                    "access must be all, write, read, or decl",
                ));
            }
        }
        let mut args = vec!["refs".into(), "--no-sync".into(), "--json".into()];
        if let Some(p) = path_prefix {
            args.push("--prefix".into());
            args.push(p);
        }
        if let Some(a) = access {
            args.push("--access".into());
            args.push(a);
        }
        if let Some(l) = limit {
            args.push("--limit".into());
            args.push(l.clamp(1, 200).to_string());
        }
        if let Some(m) = max_tokens {
            args.push("--max-tokens".into());
            args.push(m.min(16000).to_string());
        }
        args.push("--".into());
        args.push(target);
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg refs task failed"))?
}

#[tauri::command]
async fn fcg_conflicts(
    root: String,
    paths: Option<Vec<String>>,
    context: Option<u8>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgPool::canonical_root(&root)?;
        let mut args = vec!["conflicts".into(), "--no-sync".into(), "--json".into()];
        if let Some(c) = context {
            args.push("--context".into());
            args.push(c.min(10).to_string());
        }
        if let Some(m) = max_tokens {
            args.push("--max-tokens".into());
            args.push(m.min(16000).to_string());
        }
        if let Some(list) = paths {
            fcg::validate_paths(&canonical, &list)?;
            if !list.is_empty() {
                args.push("--".into());
                args.extend(list);
            }
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg conflicts task failed"))?
}

#[tauri::command]
async fn fcg_overlap(
    root: String,
    peer: Option<String>,
    include_tests: Option<bool>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(p) = peer.as_deref() {
            fcg::validate_hex_id(p, "peer")?;
        }
        let mut args = vec!["overlap".into(), "--no-sync".into(), "--json".into()];
        if include_tests == Some(true) {
            args.push("--include-tests".into());
        }
        if let Some(m) = max_tokens {
            args.push("--max-tokens".into());
            args.push(m.min(16000).to_string());
        }
        if let Some(p) = peer {
            args.push("--".into());
            args.push(p);
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg overlap task failed"))?
}

#[tauri::command]
async fn fcg_stats(root: String) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec!["stats".into(), "--no-sync".into(), "--json".into()];
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg stats task failed"))?
}

#[tauri::command]
async fn fcg_dead(
    root: String,
    exported_only: Option<bool>,
    limit: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["dead".into(), "--no-sync".into(), "--json".into()];
        if exported_only == Some(true) {
            args.push("--exported-only".into());
        }
        if let Some(l) = limit {
            args.push("--limit".into());
            args.push(l.clamp(1, 500).to_string());
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg dead task failed"))?
}

#[tauri::command]
async fn fcg_cycles(root: String, limit: Option<u32>) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut args = vec!["cycles".into(), "--no-sync".into(), "--json".into()];
        if let Some(l) = limit {
            args.push("--limit".into());
            args.push(l.clamp(1, 200).to_string());
        }
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg cycles task failed"))?
}

#[tauri::command]
async fn fcg_boundaries(root: String) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec!["boundaries".into(), "--no-sync".into(), "--json".into()];
        fcg::run_fcg_cli_json(&root, args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg boundaries task failed"))?
}

#[tauri::command]
async fn fcg_slice(
    state: State<'_, Arc<fcg::FcgPool>>,
    root: String,
    spans: Vec<String>,
    context_lines: Option<u8>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgPool::canonical_root(&root)?;
        fcg::validate_spans(&canonical, &spans)?;
        let mut args = serde_json::json!({ "spans": spans, "json": true });
        if let Some(c) = context_lines {
            args["contextLines"] = Value::from(c.min(10));
        }
        if let Some(m) = max_tokens {
            args["maxTokens"] = Value::from(m.min(4000));
        }
        pool.call_tool(&root, "fcg_slice", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg slice task failed"))?
}


#[tauri::command]
async fn fcg_affected(
    root: String,
    targets: Option<Vec<String>>,
    max_hops: Option<u8>,
    max_tokens: Option<u32>,
) -> BridgeResult<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(bin) = fcg::resolve_fcg_binary() else {
            return Err(BridgeError::new("FCG_NOT_INSTALLED", "fcg is not installed on PATH"));
        };
        let canonical = resolve_workspace(&root)?;
        test_runner::run_fcg_affected(&bin, &canonical, &targets.unwrap_or_default(), max_hops, max_tokens)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_TASK_FAILED", "fcg affected task failed"))?
}

#[tauri::command]
async fn fcg_lsp_workspace(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    input: Value,
    on_event: Channel<()>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || pool.workspace(&root, input, Some(on_event)))
        .await
        .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "workspace diagnostics failed"))?
}

#[tauri::command]
async fn fcg_lsp_status(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || pool.status(&root))
        .await
        .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp status task failed"))?
}

#[tauri::command]
async fn fcg_lsp_definition(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    limit: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        let args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1),
            "limit": limit.unwrap_or(25).clamp(1, 200)
        });
        pool.call_method(&root, "lsp/definition", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp definition task failed"))?
}

#[tauri::command]
async fn fcg_lsp_references(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    include_declaration: Option<bool>,
    limit: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        let args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1),
            "includeDeclaration": include_declaration.unwrap_or(true),
            "limit": limit.unwrap_or(50).clamp(1, 500)
        });
        pool.call_method(&root, "lsp/references", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp references task failed"))?
}

#[tauri::command]
async fn fcg_lsp_hover(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        let args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1)
        });
        pool.call_method(&root, "lsp/hover", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp hover task failed"))?
}

#[tauri::command]
async fn fcg_lsp_diagnostics(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    severity: Option<String>,
    limit: Option<u32>,
    text: Option<String>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        if let Some(sev) = severity.as_deref() {
            if !matches!(sev, "error" | "warning" | "info" | "hint") {
                return Err(BridgeError::new(
                    "FCG_INVALID_INPUT",
                    "severity must be error, warning, info, or hint",
                ));
            }
        }
        if let Some(buf) = text.as_deref() {
            if buf.len() > fcg::MAX_FRAME_BYTES {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "buffer exceeds maximum size for live diagnostics",
                ));
            }
        }
        let mut args = serde_json::json!({
            "path": path,
            "limit": limit.unwrap_or(100).clamp(1, 500)
        });
        if let Some(sev) = severity {
            args["severity"] = Value::String(sev);
        }
        if let Some(buf) = text {
            args["text"] = Value::String(buf);
        }
        pool.call_method(&root, "lsp/diagnostics", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp diagnostics task failed"))?
}

#[tauri::command]
async fn fcg_lsp_completion(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    limit: Option<u32>,
    text: Option<String>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        if let Some(buf) = text.as_deref() {
            if buf.len() > fcg::MAX_FRAME_BYTES {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "buffer exceeds maximum size for completion",
                ));
            }
        }
        let mut args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1),
            "limit": limit.unwrap_or(60).clamp(1, 200)
        });
        if let Some(buf) = text {
            args["text"] = Value::String(buf);
        }
        pool.call_method(&root, "lsp/completion", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp completion task failed"))?
}

#[tauri::command]
async fn fcg_lsp_signature_help(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    text: Option<String>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        if let Some(buf) = text.as_deref() {
            if buf.len() > fcg::MAX_FRAME_BYTES {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "buffer exceeds maximum size for signature help",
                ));
            }
        }
        let mut args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1)
        });
        if let Some(buf) = text {
            args["text"] = Value::String(buf);
        }
        pool.call_method(&root, "lsp/signature_help", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp signature help task failed"))?
}

#[tauri::command]
async fn fcg_lsp_formatting(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    tab_size: Option<u32>,
    insert_spaces: Option<bool>,
    text: Option<String>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        if let Some(buf) = text.as_deref() {
            if buf.len() > fcg::MAX_FRAME_BYTES {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "buffer exceeds maximum size for formatting",
                ));
            }
        }
        let mut args = serde_json::json!({
            "path": path,
            "tabSize": tab_size.unwrap_or(2).clamp(1, 16),
            "insertSpaces": insert_spaces.unwrap_or(true)
        });
        if let Some(buf) = text {
            args["text"] = Value::String(buf);
        }
        pool.call_method(&root, "lsp/formatting", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp formatting task failed"))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FcgLspCodeActionsRequest {
    root: String,
    path: String,
    line: u32,
    col: u32,
    end_line: Option<u32>,
    end_col: Option<u32>,
    limit: Option<u32>,
    text: Option<String>,
}

#[tauri::command]
async fn fcg_lsp_code_actions(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    req: FcgLspCodeActionsRequest,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&req.root)?;
        fcg::validate_relative_path(&canonical, &req.path)?;
        if let Some(buf) = req.text.as_deref() {
            if buf.len() > fcg::MAX_FRAME_BYTES {
                return Err(BridgeError::new(
                    "FCG_FRAME_TOO_LARGE",
                    "buffer exceeds maximum size for code actions",
                ));
            }
        }
        let start_line = req.line.max(1);
        let start_col = req.col.max(1);
        let mut args = serde_json::json!({
            "path": req.path,
            "line": start_line,
            "col": start_col,
            "endLine": req.end_line.unwrap_or(start_line).max(start_line),
            "endCol": req.end_col.unwrap_or(start_col).max(1),
            "limit": req.limit.unwrap_or(20).clamp(1, 100)
        });
        if let Some(buf) = req.text {
            args["text"] = Value::String(buf);
        }
        pool.call_method(&req.root, "lsp/code_actions", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp code actions task failed"))?
}

#[tauri::command]
async fn fcg_lsp_symbols(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    limit: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        let args = serde_json::json!({
            "path": path,
            "limit": limit.unwrap_or(100).clamp(1, 500)
        });
        pool.call_method(&root, "lsp/symbols", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp symbols task failed"))?
}

#[tauri::command]
async fn fcg_lsp_calls(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    direction: Option<String>,
    limit: Option<u32>,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        let dir = direction.unwrap_or_else(|| "incoming".to_string());
        if !matches!(dir.as_str(), "incoming" | "outgoing") {
            return Err(BridgeError::new(
                "FCG_INVALID_INPUT",
                "direction must be incoming or outgoing",
            ));
        }
        let args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1),
            "direction": dir,
            "limit": limit.unwrap_or(50).clamp(1, 200)
        });
        pool.call_method(&root, "lsp/call_hierarchy", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp calls task failed"))?
}

#[tauri::command]
async fn fcg_lsp_rename_preview(
    state: State<'_, Arc<fcg::FcgLspPool>>,
    root: String,
    path: String,
    line: u32,
    col: u32,
    new_name: String,
) -> BridgeResult<Value> {
    let pool = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let canonical = fcg::FcgLspPool::canonical_root(&root)?;
        fcg::validate_relative_path(&canonical, &path)?;
        fcg::validate_new_name(&new_name)?;
        let args = serde_json::json!({
            "path": path,
            "line": line.max(1),
            "col": col.max(1),
            "newName": new_name
        });
        pool.call_method(&root, "lsp/renamePreview", args)
    })
    .await
    .map_err(|_| BridgeError::new("FCG_LSP_TASK_FAILED", "fcg lsp rename preview task failed"))?
}

#[tauri::command]
async fn context_path_ignored(root: String, path: String) -> BridgeResult<bool> {
    blocking(move || {
        let workspace = resolve_workspace(&root)?;
        if path.is_empty() || !Path::new(&path).components().all(|c| matches!(c, std::path::Component::Normal(_))) {
            return Err(BridgeError::new("CONTEXT_PATH", "Expected a workspace-relative file"));
        }
        workspace::check_context_ignore(&workspace, &path)
    }).await
}

#[tauri::command]
async fn testing_read_config(root: String) -> BridgeResult<test_runner::TestingConfigResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = resolve_workspace(&root)?;
        test_runner::read_testing_config(&workspace.to_string_lossy())
    })
        .await
        .map_err(|_| BridgeError::new("TESTING_TASK_FAILED", "testing config task failed"))?
}

#[tauri::command]
async fn testing_run(
    root: String,
    profile: String,
    approved_hash: String,
    timeout_secs: Option<u64>,
) -> BridgeResult<test_runner::TestingRunResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let workspace = resolve_workspace(&root)?;
        test_runner::run_approved_profile(&workspace.to_string_lossy(), &profile, &approved_hash, timeout_secs)
    })
    .await
    .map_err(|_| BridgeError::new("TESTING_TASK_FAILED", "testing run task failed"))?
}

pub fn run() {
    #[cfg(all(target_os = "macos", debug_assertions))]
    responsibility::claim();
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    if wake::service_passthrough().is_some() {
        std::process::exit(1);
    }
    #[cfg(target_os = "linux")]
    preview_gtk::renderer_fallback();
    let builder = tauri::Builder::default().register_uri_scheme_protocol(preview_file::SCHEME, |context, request| {
        context.app_handle().state::<preview::Previews>().files.respond(context.webview_label(), &request)
    }).register_uri_scheme_protocol(custom_screen::SCHEME, |context, request| {
        custom_screen::respond(context.app_handle(), context.webview_label(), &request)
    });
    // A second launch reopens the window over the session bus on Linux, or via Tauri's named
    // mutex on Windows; first, so it exits before anything else starts.
    #[cfg(target_os = "linux")]
    let builder = if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some() || std::env::var_os("XDG_RUNTIME_DIR").is_some_and(|dir| Path::new(&dir).join("bus").exists()) {
        builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| background::launched_again(app, &args)))
    } else {
        builder
    };
#[cfg(target_os = "windows")]
let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| background::show(app)));
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        if let Some(quick) = app.try_state::<Arc<quick::Quick>>() {
                            quick.pressed(app);
                        }
                    }
                })
                .build(),
        );
    #[cfg(feature = "updater")]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data)?;
            approvals::init(&app_data);
            computer::init(&app_data);
            simulator::init(&app_data);
            android::init(&app_data);
            sign_ins::init(&app_data);
            #[cfg(debug_assertions)]
            automation::start(app.handle(), &app_data);
            let resource_dir = app.path().resource_dir().ok();
            // Signed builds keep keys in the OS keychain. Development builds are re-signed on
            // every rebuild, which makes the keychain prompt each time, so they use a file, as
            // does a Linux with no Secret Service.
            let credentials = CredentialStorage::select(
                &app_data,
                app.path().home_dir().ok().as_deref(),
                std::env::var("RUNRAIL_DESKTOP_CREDENTIAL_VAULT").ok().as_deref(),
                cfg!(debug_assertions),
                connections::os_keychain_available(),
            );
            notify::install(app.handle());
            let handle = app.handle().clone();
            let emit: engine::Emitter = Arc::new(move |name, payload| {
                let _ = handle.emit(name, payload);
            });
            if let Some(window) = app.get_webview_window("main") {
                restore_window(&window, &app_data);
                #[cfg(target_os = "macos")]
                titlebar::position_traffic_lights(&window);
                #[cfg(target_os = "linux")]
                preview_gtk::install(&window);
            }
            app.manage(preview::Previews::default());
            app.manage(Arc::new(fcg::FcgPool::default()));
            app.manage(Arc::new(fcg::FcgLspPool::default()));
            app.manage(custom_screen::CustomScreen::default());
            let resolver = app.handle().clone();
            let assets: phone::Assets = Arc::new(move |path| resolver.asset_resolver().get(path.to_string()).map(|asset| (asset.bytes, asset.mime_type)));
            let phone = phone::Phone::for_app(&app_data, &app.config().identifier, Arc::clone(&emit), assets);
            phone.start_if_enabled();
            app.manage(phone);
            let quick = quick::Quick::new(&app_data);
            quick.start(app.handle());
            app.manage(quick);
            let daemon = daemon_client::DaemonBridge::new(
                resource_dir.clone(),
                Some(app_data.join("mcp-servers.json")),
                Arc::clone(&emit),
            );
            app.manage(HostState {
                startup: startup::Startup::new(&app_data),
                keep_awake: power::KeepAwake::default(),
                background: background::Background::default(),
                quit_guard: AtomicBool::new(false),
                saved_for_exit: AtomicBool::new(false),
                asked_to_save: AtomicBool::new(false),
                daemon,
                supervisor: Supervisor::new(app_data, resource_dir, credentials, emit),
            });
            // The window starts hidden: a login launch keeps it so, in the menu bar, and the page's
            // answer about pending work decides whether the app stays.
            if let Ok(home) = home_dir() {
                wake::start_notes(home.clone());
                let identifier = app.config().identifier.clone();
                let woken = wake::woken();
                let _ = std::thread::Builder::new().name("runrail-wake-refresh".into()).spawn(move || {
                    // Rewriting the agent restarts it, which would stop the service that opened this launch.
                    if !woken {
                        wake::refresh(&identifier, &home);
                    }
                    #[cfg(any(target_os = "linux", target_os = "windows"))]
                    login::refresh(&identifier);
                });
            }
            if login::launched_at_login() || wake::woken() {
                background::hide(app.handle());
            } else if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                #[cfg(target_os = "macos")]
                titlebar::position_traffic_lights(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == quick::LABEL {
                // Quick chat only ever hides; the shortcut brings it back.
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
                return;
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)) {
                if let Some(wv) = window.app_handle().get_webview_window("main") {
                    titlebar::position_traffic_lights(&wv);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Pending work keeps the app in the menu bar; only Quit stops it.
                if background::stays(window.app_handle()) {
                    api.prevent_close();
                    remember_window(window);
                    background::hide(window.app_handle());
                    return;
                }
                if quit_guarded(window.app_handle()) {
                    api.prevent_close();
                    confirm_quit(window.app_handle().clone());
                    return;
                }
                remember_window(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            computer_access,
            computer_request_access,
            computer_open_settings,
            computer_running_apps,
            computer_allowed,
            computer_allow,
            computer_disallow,
            computer_act,
            simulator_status,
            simulator_devices,
            simulator_boot,
            simulator_shutdown,
            simulator_open,
            simulator_screenshot,
            simulator_apps,
            simulator_install,
            simulator_launch,
            simulator_open_url,
            simulator_input,
            simulator_agents,
            android_status,
            android_devices,
            android_boot,
            android_shutdown,
            android_screenshot,
            android_apps,
            android_install,
            android_launch,
            android_open_url,
            android_input,
            android_agents,
            sign_ins_saved,
            sign_ins_support,
            sign_ins_forget,
            engine_start,
            engine_stop,
            engine_list,
            control_rpc,
            github_relay_status,
            github_relay_pair,
            github_relay_unpair,
            github_relay_fetch_events,
            github_relay_acknowledge,
            system_engine,
            connection_secret_set,
            connection_secret_from_clipboard,
            auth_open,
            auth_submit_input,
            control_health,
            control_stream_start,
            control_stream_stop,
            thread_forget,
            workspace_inspect,
            workspace_pick,
            app_starters,
            app_create,
            problem_report,
            archive_pick,
            workspace_reveal,
            workspace_open_in,
            workspace_read_image,
            open_in_apps,
            attachment_save,
            instructions_read,
            instructions_write,
            mcp_list,
            mcp_save,
            mcp_set_enabled,
            mcp_remove,
            mcp_import,
            other_tools_scan,
            other_skill_import,
            other_agent_import,
            keep_awake,
            quit_guard,
            app_quit,
            background_hold,
            login_item_status,
            login_item_set,
            wake_service_status,
            remote_list,
            remote_save,
            remote_remove,
            remote_check,
            remote_forward_list,
            remote_forward_add,
            remote_forward_remove,
            ssh_hosts,
            phone_status,
            phone_set,
            phone_pair,
            phone_forget,
            phone_answer,
            phone_share_thread,
            phone_publish,
            phone_unshare,
            phone_hook_create,
            phone_hook_remove,
            quick_status,
            quick_set,
            quick_context,
            quick_theme,
            quick_submit,
            quick_hide,
            phone_set_push,
            phone_push_targets,
            tailscale_status,
            tailscale_serve,
            wake_service_set,
            launch_woken,
            notify_status,
            notify_request,
            notify_send,
            notify_clear,
            notify_take_opened,
            voice_devices,
            voice_models,
            voice_model_download,
            voice_model_cancel,
            voice_model_remove,
            voice_start,
            voice_stop,
            voice_cancel,
            shells_list,
            skill_import,
            agents_list,
            agent_save,
            agent_remove,
            state_load,
            state_save,
            state_flushed,
            host_info,
            startup_ready,
            update_check,
            update_install,
            preview_file,
            preview_open,
            custom_screen_open,
            custom_screen_bounds,
            custom_screen_close,
            custom_screen_request,
            custom_screen_reply,
            preview_bounds,
            preview_action,
            preview_external,
            preview_close,
            preview_retain,
            preview_script,
            preview_eval,
            preview_screenshot,
            preview_zoom,
            fcg_status,
            fcg_find,
            fcg_outline,
            fcg_explore,
            fcg_impact,
            fcg_slice,
            fcg_trace,
            fcg_affected,
            fcg_diff,
            fcg_review,
            fcg_refs,
            fcg_conflicts,
            fcg_overlap,
            fcg_stats,
            fcg_dead,
            fcg_cycles,
            fcg_boundaries,
            fcg_lsp_status,
            fcg_lsp_workspace,
            fcg_lsp_definition,
            fcg_lsp_references,
            fcg_lsp_hover,
            fcg_lsp_diagnostics,
            fcg_lsp_completion,
            fcg_lsp_signature_help,
            fcg_lsp_formatting,
            fcg_lsp_code_actions,
            fcg_lsp_symbols,
            fcg_lsp_calls,
            fcg_lsp_rename_preview,
            context_path_ignored,
            testing_read_config,
            testing_run,
            ide_files::ide_search,
            ide_files::ide_change,
            large_file::ide_file_page,
            large_file::ide_save_page,
            large_file::ide_find_page,
        ])
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(err) => {
            eprintln!("error while building the Runrail desktop app: {err}");
            std::process::exit(1);
        }
    };
    app.run(|handle, event| {
        if let RunEvent::ExitRequested { api, code, .. } = &event {
            // A requested exit code is the app's own exit; the person's Quit carries none.
            if code.is_none() && quit_guarded(handle) {
                api.prevent_exit();
                confirm_quit(handle.clone());
                return;
            }
            if save_before_exit(handle, code.unwrap_or(0)) {
                api.prevent_exit();
                return;
            }
            if let Some(window) = handle.get_window("main") {
                remember_window(&window);
            }
        }
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = &event {
            if handle.try_state::<HostState>().is_some_and(|state| state.background.hidden()) {
                background::show(handle);
            }
        }
        if matches!(event, RunEvent::Exit) {
            if let Some(fcg_pool) = handle.try_state::<Arc<fcg::FcgPool>>() {
                fcg_pool.shutdown_all();
            }
            if let Some(lsp_pool) = handle.try_state::<Arc<fcg::FcgLspPool>>() {
                lsp_pool.shutdown_all();
            }
            if let Some(phone) = handle.try_state::<Arc<phone::Phone>>() {
                phone.shutdown();
            }
            if let Ok(home) = home_dir() {
                wake::note_quit(&home);
            }
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            voice::shutdown();
            if let Some(state) = handle.try_state::<HostState>() {
                state.supervisor.stop_all();
                state.daemon.shutdown_if_spawned();
            }
        }
    });
}

/// Puts the main window back where it was, if that place is still on a screen.
fn restore_window(window: &tauri::WebviewWindow, app_data: &Path) {
    let Some(state) = window_state::load(app_data) else {
        return;
    };
    let screens: Vec<window_state::Screen> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| window_state::Screen { x: monitor.position().x, y: monitor.position().y, width: monitor.size().width, height: monitor.size().height })
        .collect();
    if !state.on_screen(&screens) {
        return;
    }
    let _ = window.set_size(tauri::PhysicalSize::new(state.width, state.height));
    let _ = window.set_position(tauri::PhysicalPosition::new(state.x, state.y));
    if state.maximized {
        let _ = window.maximize();
    }
}

fn remember_window(window: &tauri::Window) {
    if window.label() != "main" || window.is_minimized().unwrap_or(true) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    let Ok(app_data) = window.app_handle().path().app_data_dir() else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    window_state::save(&app_data, &window_state::WindowState { x: position.x, y: position.y, width: size.width, height: size.height, maximized });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quoted_names(text: &str) -> Vec<String> {
        text.lines().filter_map(|line| line.trim().strip_prefix('"')?.strip_suffix("\",").map(str::to_string)).collect()
    }

    /// A command missing from the manifest stops working; one granted beyond the main webview
    /// reaches a previewed page.
    #[test]
    fn every_command_is_granted_to_the_main_webview_and_quick_chat_gets_its_own_three() {
        let source = include_str!("lib.rs");
        let handler = source.split("generate_handler![").nth(1).unwrap().split("])").next().unwrap();
        // Tauri exposes the function name even when the handler uses a module path.
        let mut handled: Vec<String> = handler
            .lines()
            .map(|line| line.trim().trim_end_matches(','))
            .filter(|path| !path.is_empty())
            .filter_map(|path| path.rsplit("::").next().map(str::to_owned))
            .collect();
        let build = include_str!("../build.rs");
        let mut listed = quoted_names(build.split("const COMMANDS").nth(1).unwrap().split("];").next().unwrap());
        handled.sort();
        listed.sort();
        assert_eq!(handled, listed);

        let capabilities = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities")).unwrap();
        let mut granted = Vec::new();
        for entry in capabilities {
            let capability: Value = serde_json::from_str(&std::fs::read_to_string(entry.unwrap().path()).unwrap()).unwrap();
            assert!(capability.get("windows").is_none(), "a window capability covers every webview in it");
            assert!(capability.get("remote").is_none());
            let mut commands = Vec::new();
            for permission in capability["permissions"].as_array().unwrap() {
                if let Some(command) = permission.as_str().and_then(|name| name.strip_prefix("allow-")) {
                    commands.push(command.replace('-', "_"));
                }
            }
            if capability["webviews"] == serde_json::json!([quick::LABEL]) {
                // Quick chat's window reads what was in front, hands on, and hides.
                commands.sort();
                assert_eq!(commands, ["quick_context", "quick_hide", "quick_submit", "quick_theme"]);
                assert_eq!(capability["permissions"].as_array().unwrap().len(), commands.len());
            } else if capability["webviews"] == serde_json::json!([custom_screen::LABEL]) {
                commands.sort();
                assert_eq!(commands, ["custom_screen_request"]);
                assert_eq!(capability["permissions"].as_array().unwrap().len(), commands.len());
            } else {
                assert_eq!(capability["webviews"], serde_json::json!(["main"]));
            }
            granted.extend(commands);
        }
        granted.sort();
        assert_eq!(granted, listed);
    }
}
