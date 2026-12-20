//! Entrypoint for `runraild`, the headless supervisor daemon for Runrail.
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod config;
mod error;
mod http;
mod protocol;
mod server;
mod stream;
mod supervisor;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use server::{bind_listener, serve, DaemonConfig, DaemonState};
use supervisor::EngineSupervisor;

static SIGNAL_STOP: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn handle_signal(_sig: libc::c_int) {
    SIGNAL_STOP.store(true, Ordering::Release);
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn install_signal_handlers() {
    // SAFETY: `handle_signal` is an `extern "C"` function that performs only an async-signal-safe
    // atomic store to `SIGNAL_STOP`.
    unsafe {
        libc::signal(
            libc::SIGINT,
            handle_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGTERM,
            handle_signal as *const () as libc::sighandler_t,
        );
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
unsafe extern "system" fn handle_console_ctrl(ctrl_type: u32) -> i32 {
    use windows_sys::Win32::System::Console::{CTRL_BREAK_EVENT, CTRL_CLOSE_EVENT, CTRL_C_EVENT};
    if matches!(
        ctrl_type,
        CTRL_C_EVENT | CTRL_BREAK_EVENT | CTRL_CLOSE_EVENT
    ) {
        SIGNAL_STOP.store(true, Ordering::Release);
        return 1;
    }
    0
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn install_signal_handlers() {
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
    // SAFETY: `handle_console_ctrl` only performs an atomic store to `SIGNAL_STOP`.
    unsafe {
        SetConsoleCtrlHandler(Some(handle_console_ctrl), 1);
    }
}

#[cfg(not(any(unix, windows)))]
fn install_signal_handlers() {}

fn parse_args() -> Result<Option<DaemonConfig>, String> {
    let mut config = DaemonConfig::default_paths()?;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--version" | "-V" => {
                println!("runraild {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            "--help" | "-h" => {
                println!(
                    "runraild {}\n\nUsage: runraild [--data-dir PATH] [--socket PATH] [--pid-file PATH] [--mcp-store PATH]",
                    env!("CARGO_PKG_VERSION")
                );
                return Ok(None);
            }
            "--data-dir" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--data-dir requires a path".to_string())?;
                config.data_dir = PathBuf::from(value);
            }
            "--socket" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--socket requires a path".to_string())?;
                config.socket_path = PathBuf::from(value);
            }
            "--pid-file" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--pid-file requires a path".to_string())?;
                config.pid_path = PathBuf::from(value);
            }
            "--mcp-store" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--mcp-store requires a path".to_string())?;
                let path = PathBuf::from(value);
                if !path.is_absolute() {
                    return Err("--mcp-store path must be absolute".to_string());
                }
                config.mcp_store_path = path;
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    Ok(Some(config))
}

fn main() {
    let config = match parse_args() {
        Ok(Some(config)) => config,
        Ok(None) => return,
        Err(err) => {
            eprintln!("runraild: {err}");
            std::process::exit(2);
        }
    };

    install_signal_handlers();

    let listener = match bind_listener(&config) {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("runraild: {err}");
            std::process::exit(1);
        }
    };

    let supervisor =
        EngineSupervisor::with_mcp_store(config.data_dir.clone(), config.mcp_store_path.clone());
    let state = DaemonState::new(config, supervisor);
    let signal_state = Arc::clone(&state);
    let _ = thread::Builder::new()
        .name("runraild-signal".into())
        .spawn(move || loop {
            if SIGNAL_STOP.load(Ordering::Acquire) || signal_state.is_shutting_down() {
                signal_state.request_shutdown();
                break;
            }
            thread::sleep(Duration::from_millis(100));
        });

    eprintln!(
        "runraild {} listening on {}",
        env!("CARGO_PKG_VERSION"),
        state.config.socket_path.display()
    );
    serve(listener, state);
}
