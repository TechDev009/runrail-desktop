//! Native macOS traffic light positioning.
//!
//! Tauri's `trafficLightPosition` config is a no-op when the `unstable` feature is enabled
//! because `wry` skips repositioning for child webviews (`build_as_child`). This helper adjusts
//! the native `NSTitlebarContainerView` and standard window buttons directly so the close,
//! minimize, and zoom controls sit vertically centered in the 48px app header bar.

use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect};

/// Matches `--header-h` in `src/styles/tokens.css`.
const HEADER_HEIGHT: f64 = 48.0;
/// Left inset for the close button (pt).
const TRAFFIC_LIGHT_X: f64 = 16.0;

/// Repositions the macOS close, miniaturize, and zoom buttons to align with the 48px header.
///
/// Safe to call repeatedly (on startup, resize, and focus) because it is idempotent and skips
/// fullscreen windows where macOS owns the titlebar layout.
pub fn position_traffic_lights(window: &tauri::WebviewWindow) {
    let Ok(ns_window_ptr) = window.ns_window() else {
        return;
    };
    // SAFETY: Tauri's `WebviewWindow::ns_window()` returns a valid `NSWindow*` (or null), and
    // `position_traffic_lights` is invoked on the main thread from Tauri's window lifecycle hooks.
    #[allow(unsafe_code)]
    unsafe {
        let Some(ns_window) = (ns_window_ptr as *mut NSWindow).as_ref() else {
            return;
        };
        if ns_window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let Some(close) = ns_window.standardWindowButton(NSWindowButton::CloseButton) else {
            return;
        };
        let Some(miniaturize) = ns_window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
            return;
        };
        let Some(zoom) = ns_window.standardWindowButton(NSWindowButton::ZoomButton) else {
            return;
        };
        let Some(title_bar_view) = close.superview() else {
            return;
        };
        let Some(title_bar_container) = title_bar_view.superview() else {
            return;
        };

        let window_frame = ns_window.frame();
        let mut container_frame = title_bar_container.frame();
        container_frame.size.height = HEADER_HEIGHT;
        container_frame.origin.y = window_frame.size.height - HEADER_HEIGHT;
        title_bar_container.setFrame(container_frame);

        let close_frame = close.frame();
        let mini_frame = miniaturize.frame();
        let space_between = mini_frame.origin.x - close_frame.origin.x;

        let buttons = [close, miniaturize, zoom];
        for (i, button) in buttons.iter().enumerate() {
            let rect: NSRect = button.frame();
            let y = (HEADER_HEIGHT - rect.size.height) / 2.0;
            let x = TRAFFIC_LIGHT_X + (i as f64 * space_between);
            button.setFrameOrigin(NSPoint::new(x, y));
        }
    }
}
