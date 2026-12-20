//! OS desktop shell lifecycle: power assertions, window placement persistence, launch timing, and
//! login-item autostart registration.

/// Keeps the computer from going to sleep while a turn runs, when the person asks for that. On
/// macOS it holds one `caffeinate -i` process (with `-d`, the display stays on too) tied to this
/// app's own process id, so it ends with the app even if the app is killed. On Linux it holds
/// logind's idle and sleep inhibitors (`systemd-inhibit --list` shows them) and, for the display,
/// the session's screensaver inhibitor; the system drops each when the app's connection closes.
/// On Windows it holds `SetThreadExecutionState` through `keepawake`.
pub mod power {
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    use std::process::Child;
    #[cfg(target_os = "macos")]
    use std::process::{Command, Stdio};
    use std::sync::Mutex;

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    type Hold = Child;
    #[cfg(target_os = "linux")]
    type Hold = linux::Hold;
    #[cfg(target_os = "windows")]
    type Hold = windows::Hold;

    #[derive(Default)]
    pub struct KeepAwake {
        /// The running hold, and whether it keeps the display on.
        child: Mutex<Option<(Hold, bool)>>,
    }

    impl KeepAwake {
        /// Returns whether the system is being kept awake after the call.
        pub fn set(&self, on: bool, display: bool) -> bool {
            let Ok(mut child) = self.child.lock() else {
                return false;
            };
            if let Some((running, _)) = child.as_mut() {
                if !alive(running) {
                    *child = None;
                }
            }
            if child.as_ref().is_some_and(|(_, held)| !on || *held != display) {
                stop(child.take().map(|(running, _)| running));
            }
            if on && child.is_none() {
                *child = start(display).map(|running| (running, display));
            }
            child.is_some()
        }
    }

    impl Drop for KeepAwake {
        fn drop(&mut self) {
            if let Ok(mut child) = self.child.lock() {
                stop(child.take().map(|(running, _)| running));
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn start(display: bool) -> Option<Child> {
        let pid = std::process::id().to_string();
        let flags: &[&str] = if display { &["-i", "-d"] } else { &["-i"] };
        Command::new("/usr/bin/caffeinate")
            .env_clear()
            .args(flags)
            .args(["-w", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .ok()
    }

    #[cfg(target_os = "linux")]
    fn start(display: bool) -> Option<Hold> {
        linux::Hold::new(display)
    }

    #[cfg(target_os = "windows")]
    fn start(display: bool) -> Option<Hold> {
        windows::Hold::new(display)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    fn start(_display: bool) -> Option<Child> {
        None
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    fn alive(child: &mut Child) -> bool {
        matches!(child.try_wait(), Ok(None))
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    fn alive(_hold: &mut Hold) -> bool {
        true
    }

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    fn stop(child: Option<Child>) {
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    fn stop(hold: Option<Hold>) {
        drop(hold);
    }

    #[cfg(target_os = "windows")]
    mod windows {
        const NAME: &str = "Runrail";
        const REASON: &str = "A thread is running";

        pub struct Hold {
            _system: keepawake::KeepAwake,
        }

        impl Hold {
            pub fn new(display: bool) -> Option<Self> {
                let system = keepawake::Builder::default()
                    .idle(true)
                    .sleep(true)
                    .display(display)
                    .reason(REASON)
                    .app_name(NAME)
                    .app_reverse_domain("com.runrail.desktop")
                    .create()
                    .ok()?;
                Some(Self { _system: system })
            }
        }
    }

    #[cfg(target_os = "linux")]
    mod linux {
        use zbus::blocking::Connection;

        const NAME: &str = "Runrail";
        const REASON: &str = "A thread is running";
        const SCREENSAVER: &str = "org.freedesktop.ScreenSaver";

        pub struct Hold {
            _system: keepawake::KeepAwake,
            _display: Option<Display>,
        }

        impl Hold {
            /// Without logind (no system bus, or no systemd) nothing is held.
            pub fn new(display: bool) -> Option<Self> {
                let system = keepawake::Builder::default().idle(true).sleep(true).reason(REASON).app_name(NAME).app_reverse_domain("com.runrail.desktop").create().ok()?;
                let display = if display { Some(Display::new()?) } else { None };
                Some(Self { _system: system, _display: display })
            }
        }

        /// The screensaver inhibitor, held here rather than through keepawake: its release unwraps
        /// the D-Bus answer, and a release build aborts on that panic.
        struct Display {
            connection: Connection,
            cookie: u32,
        }

        impl Display {
            fn new() -> Option<Self> {
                let connection = Connection::session().ok()?;
                let reply = connection.call_method(Some(SCREENSAVER), "/org/freedesktop/ScreenSaver", Some(SCREENSAVER), "Inhibit", &(NAME, REASON)).ok()?;
                let cookie = reply.body().deserialize::<u32>().ok()?;
                Some(Self { connection, cookie })
            }
        }

        impl Drop for Display {
            fn drop(&mut self) {
                let _ = self.connection.call_method(Some(SCREENSAVER), "/org/freedesktop/ScreenSaver", Some(SCREENSAVER), "UnInhibit", &(self.cookie,));
            }
        }
    }

    #[cfg(all(test, target_os = "macos"))]
    mod tests {
        use super::*;

        #[test]
        fn holds_one_assertion_and_lets_it_go() {
            let keep = KeepAwake::default();
            let pid = || keep.child.lock().unwrap().as_ref().unwrap().0.id();
            assert!(keep.set(true, false));
            let first = pid();
            assert!(keep.set(true, false));
            assert_eq!(pid(), first, "a second request reuses the first");
            assert!(keep.set(true, true));
            assert_ne!(pid(), first, "keeping the display on too starts a new hold");
            assert!(!keep.set(false, true));
            assert!(!keep.set(false, false));
        }
    }
}

/// The main window's size and place, kept across launches. A saved place that no longer lands on
/// a screen (a display was unplugged) is dropped and the window opens where the system puts it.
pub mod window_state {
    use std::fs;
    use std::path::Path;

    use serde::{Deserialize, Serialize};

    use crate::store::write_atomic;

    const FILE: &str = "window-state.json";
    const MIN_WIDTH: u32 = 880;
    const MIN_HEIGHT: u32 = 600;
    const MAX_SIDE: u32 = 16_384;
    /// How much of the window's title strip has to be on a screen for the place to count.
    const VISIBLE: i64 = 64;

    #[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct WindowState {
        pub x: i32,
        pub y: i32,
        pub width: u32,
        pub height: u32,
        #[serde(default)]
        pub maximized: bool,
    }

    /// A screen's area, in the same physical pixels as the window.
    #[derive(Debug, Clone, Copy)]
    pub struct Screen {
        pub x: i32,
        pub y: i32,
        pub width: u32,
        pub height: u32,
    }

    impl WindowState {
        fn sane(&self) -> bool {
            (MIN_WIDTH / 2..=MAX_SIDE).contains(&self.width) && (MIN_HEIGHT / 2..=MAX_SIDE).contains(&self.height)
        }

        /// Whether enough of the top edge sits on some screen to grab and move the window.
        pub fn on_screen(&self, screens: &[Screen]) -> bool {
            screens.iter().any(|screen| {
                let left = i64::from(self.x).max(i64::from(screen.x));
                let right = (i64::from(self.x) + i64::from(self.width)).min(i64::from(screen.x) + i64::from(screen.width));
                let top = i64::from(self.y);
                right - left >= VISIBLE && top >= i64::from(screen.y) - VISIBLE / 2 && top < i64::from(screen.y) + i64::from(screen.height) - VISIBLE / 2
            })
        }
    }

    pub fn load(app_data: &Path) -> Option<WindowState> {
        let bytes = fs::read(app_data.join(FILE)).ok()?;
        serde_json::from_slice::<WindowState>(&bytes).ok().filter(WindowState::sane)
    }

    pub fn save(app_data: &Path, state: &WindowState) {
        if !state.sane() {
            return;
        }
        if let Ok(bytes) = serde_json::to_vec(state) {
            let _ = write_atomic(&app_data.join(FILE), &bytes);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const LAPTOP: Screen = Screen { x: 0, y: 0, width: 3024, height: 1964 };

        #[test]
        fn keeps_a_place_on_a_screen_and_drops_one_off_every_screen() {
            let state = WindowState { x: 200, y: 120, width: 2400, height: 1500, maximized: false };
            assert!(state.on_screen(&[LAPTOP]));
            // Left on a display that was unplugged, to the right of the laptop.
            assert!(!WindowState { x: 3400, ..state }.on_screen(&[LAPTOP]));
            assert!(WindowState { x: 3400, ..state }.on_screen(&[LAPTOP, Screen { x: 3024, y: 0, width: 2560, height: 1440 }]));
            // Title bar above the top of every screen.
            assert!(!WindowState { y: -400, ..state }.on_screen(&[LAPTOP]));
        }

        #[test]
        fn round_trips_and_refuses_odd_sizes() {
            let dir = std::env::temp_dir().join(format!("runrail-desktop-window-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            assert!(load(&dir).is_none());
            let state = WindowState { x: 10, y: 20, width: 1600, height: 1000, maximized: true };
            save(&dir, &state);
            assert_eq!(load(&dir), Some(state));
            save(&dir, &WindowState { width: 10, ..state });
            assert_eq!(load(&dir), Some(state));
            fs::write(dir.join(FILE), b"{\"x\":0,\"y\":0,\"width\":99999,\"height\":900}").unwrap();
            assert!(load(&dir).is_none());
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

/// How long the last launch took, from the moment the process started to the renderer saying its
/// saved state is on screen. Kept in `startup.json` so Settings → Developer and the startup budget
/// in docs/PERFORMANCE.md can read it. Holds two numbers and nothing else.
pub mod startup {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use serde::Serialize;

    use crate::store::write_atomic;

    const FILE: &str = "startup.json";
    /// A launch slower than this is a hang or a debugger, not a number worth keeping.
    const MAX_READY: Duration = Duration::from_secs(600);

    #[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct StartupTiming {
        /// Process start to ready, in milliseconds.
        pub ready_ms: u64,
        /// When the launch finished, in Unix milliseconds.
        pub at: u64,
    }

    pub struct Startup {
        started: SystemTime,
        app_data: PathBuf,
        timing: Mutex<Option<StartupTiming>>,
    }

    impl Startup {
        pub fn new(app_data: &Path) -> Self {
            Self { started: process_start().unwrap_or_else(SystemTime::now), app_data: app_data.to_path_buf(), timing: Mutex::new(None) }
        }

        /// Records the first call only; a reload of the window does not count as a launch.
        pub fn ready(&self) -> Option<StartupTiming> {
            let mut timing = self.timing.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if timing.is_none() {
                let now = SystemTime::now();
                let elapsed = now.duration_since(self.started).ok().filter(|elapsed| *elapsed <= MAX_READY)?;
                let measured = StartupTiming {
                    ready_ms: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
                    at: now.duration_since(UNIX_EPOCH).map(|at| u64::try_from(at.as_millis()).unwrap_or(u64::MAX)).unwrap_or(0),
                };
                if let Ok(bytes) = serde_json::to_vec(&measured) {
                    let _ = write_atomic(&self.app_data.join(FILE), &bytes);
                }
                *timing = Some(measured);
            }
            *timing
        }
    }

    /// When the kernel started this process, so the time the system spends loading the binary counts.
    #[cfg(target_os = "macos")]
    #[allow(unsafe_code)]
    fn process_start() -> Option<SystemTime> {
        // SAFETY: `libc::proc_bsdinfo` is a plain C struct where all-zero bytes are valid.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = libc::c_int::try_from(size_of::<libc::proc_bsdinfo>()).ok()?;
        // SAFETY: the buffer is a zeroed `proc_bsdinfo` of exactly the size passed.
        let read = unsafe { libc::proc_pidinfo(std::process::id() as libc::c_int, libc::PROC_PIDTBSDINFO, 0, std::ptr::from_mut(&mut info).cast(), size) };
        if read != size {
            return None;
        }
        Some(UNIX_EPOCH + Duration::from_secs(info.pbi_start_tvsec) + Duration::from_micros(info.pbi_start_tvusec))
    }

    #[cfg(target_os = "linux")]
    #[allow(unsafe_code)]
    fn process_start() -> Option<SystemTime> {
        // SAFETY: sysconf has no preconditions.
        let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
        let boot = std::fs::read_to_string("/proc/stat").ok()?;
        started_at(&stat, &boot, u64::try_from(ticks).ok()?)
    }

    /// Field 22 of `/proc/<pid>/stat` is the start in clock ticks after boot, and `btime` in
    /// `/proc/stat` is the boot in Unix seconds. The name in field 2 may hold spaces and parentheses.
    #[cfg(any(target_os = "linux", test))]
    fn started_at(stat: &str, boot: &str, ticks_per_second: u64) -> Option<SystemTime> {
        let after_name = &stat[stat.rfind(')')? + 1..];
        let ticks: u64 = after_name.split_whitespace().nth(19)?.parse().ok()?;
        let booted: u64 = boot.lines().find_map(|line| line.strip_prefix("btime "))?.trim().parse().ok()?;
        if ticks_per_second == 0 {
            return None;
        }
        Some(UNIX_EPOCH + Duration::from_secs(booted) + Duration::from_millis(ticks * 1_000 / ticks_per_second))
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    fn process_start() -> Option<SystemTime> {
        None
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn records_the_first_launch_only_and_writes_it() {
            let dir = std::env::temp_dir().join(format!("runrail-desktop-startup-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let startup = Startup::new(&dir);
            let first = startup.ready().expect("a launch under ten minutes is recorded");
            assert!(first.ready_ms < MAX_READY.as_millis() as u64);
            assert_eq!(startup.ready(), Some(first));
            let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join(FILE)).unwrap()).unwrap();
            assert_eq!(saved["readyMs"], first.ready_ms);
            assert_eq!(saved.as_object().unwrap().len(), 2);
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        #[test]
        fn reads_the_process_start_from_the_kernel() {
            let started = process_start().expect("the kernel answers for this process");
            assert!(started <= SystemTime::now());
            assert!(SystemTime::now().duration_since(started).unwrap() < Duration::from_secs(3_600));
        }

        #[test]
        fn a_proc_stat_line_gives_the_start_after_boot() {
            let stat = "4242 (my (odd) app) S 1 4242 4242 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 9 0 12345 104857600 2000 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0";
            let boot = "cpu  1 2 3\nbtime 1700000000\nprocesses 99\n";
            assert_eq!(started_at(stat, boot, 100), Some(UNIX_EPOCH + Duration::from_secs(1_700_000_000) + Duration::from_millis(123_450)));
            assert_eq!(started_at("4242 (x) S 1", boot, 100), None);
            assert_eq!(started_at(stat, "cpu 1\n", 100), None);
        }
    }
}

/// "Start in the menu bar at login": Runrail as the person's login item through
/// `SMAppService`, which System Settings lists under Login Items, on Linux an XDG autostart
/// entry, or on Windows an `HKCU\...\Run` entry. A login launch opens no window; the app stays in
/// the menu bar (or the tray) only while something is pending, as after a close.
#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows")), allow(dead_code))]
pub mod login {
    use serde::Serialize;

    /// What the autostart entry starts Runrail with, so the launch opens no window.
    #[cfg(not(target_os = "macos"))]
    const LOGIN_FLAG: &str = "--at-login";

    #[cfg(not(target_os = "macos"))]
    pub fn is_login_flag(arg: &str) -> bool {
        arg == LOGIN_FLAG
    }

    /// What System Settings holds for this app; an unbundled development build has no login item.
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "kebab-case")]
    pub enum LoginItem {
        On,
        Off,
        /// Registered, but the person has to allow it in System Settings > General > Login Items.
        #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
        NeedsApproval,
        Unavailable,
    }

    /// `SMAppServiceStatus`: not registered, enabled, requires approval, not found. macOS answers not
    /// found, not not registered, for an app that was never registered (seen 2026-10-10 on an ad-hoc
    /// signed bundle), so it reads as off; a register that then fails says why.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn from_status(status: isize) -> LoginItem {
        match status {
            0 | 3 => LoginItem::Off,
            1 => LoginItem::On,
            2 => LoginItem::NeedsApproval,
            _ => LoginItem::Unavailable,
        }
    }

    #[cfg(target_os = "macos")]
    mod mac {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyClass, AnyObject};
        use objc2::msg_send;
        use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager, NSError};

        // SAFETY: Links the ServiceManagement framework for `SMAppService` lookups.
        #[allow(unsafe_code)]
        #[link(name = "ServiceManagement", kind = "framework")]
        unsafe extern "C" {}

        /// `keyAEPropData` and `keyAELaunchedAsLogInItem`.
        const PROP_DATA: u32 = u32::from_be_bytes(*b"prdt");
        const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");

        #[allow(unsafe_code)]
        fn service() -> Option<Retained<AnyObject>> {
            let class = AnyClass::get(c"SMAppService")?;
            // SAFETY: `+[SMAppService mainAppService]` returns a retained/autoreleased `SMAppService` instance.
            unsafe { msg_send![class, mainAppService] }
        }

        #[allow(unsafe_code)]
        pub fn status() -> Option<isize> {
            let service = service()?;
            // SAFETY: `-[SMAppService status]` returns `NSInteger` (`isize`).
            Some(unsafe { msg_send![&*service, status] })
        }

        #[allow(unsafe_code)]
        pub fn set(on: bool) -> Result<(), String> {
            let service = service().ok_or("login items need macOS 13")?;
            // SAFETY: Both selectors match Apple's `SMAppService` NSError-returning method signatures.
            let result: Result<(), Retained<NSError>> = if on { unsafe { msg_send![&*service, registerAndReturnError: _] } } else { unsafe { msg_send![&*service, unregisterAndReturnError: _] } };
            result.map_err(|error| error.localizedDescription().to_string())
        }

        /// The launch Apple event says so when loginwindow opened the app; read while it is current.
        #[allow(unsafe_code)]
        pub fn launched_at_login() -> bool {
            let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else { return false };
            // objc2 types this method only behind its CoreServices feature, a crate for one call.
            // SAFETY: `-[NSAppleEventDescriptor paramDescriptorForKeyword:]` takes an `AEKeyword` (`u32`) and returns nullable descriptor.
            let value: Option<Retained<NSAppleEventDescriptor>> = unsafe { msg_send![&*event, paramDescriptorForKeyword: PROP_DATA] };
            value.is_some_and(|value| value.enumCodeValue() == LAUNCHED_AS_LOGIN_ITEM)
        }
    }

    #[cfg(target_os = "linux")]
    mod xdg {
        use std::path::{Path, PathBuf};

        use super::LOGIN_FLAG;

        /// `$XDG_CONFIG_HOME/autostart`, or `~/.config/autostart`.
        pub fn folder() -> Option<PathBuf> {
            let config = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|path| path.is_absolute());
            let config = config.or_else(|| std::env::var_os("HOME").map(PathBuf::from).filter(|path| path.is_absolute()).map(|home| home.join(".config")))?;
            Some(config.join("autostart"))
        }

        pub fn entry_path(folder: &Path, identifier: &str) -> PathBuf {
            folder.join(format!("{identifier}.desktop"))
        }

        /// The program a login should start: the AppImage file itself, whose mount point changes on
        /// every launch, or the installed binary.
        pub fn program() -> Option<PathBuf> {
            let image = std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|path| path.is_absolute() && path.is_file());
            image.or_else(|| std::env::current_exe().ok())
        }

        /// One argument of an `Exec` key, quoted as the Desktop Entry spec asks: `%` doubled, reserved
        /// characters inside double quotes with `"`, `` ` ``, `$` and `\` escaped, then every
        /// backslash escaped again for the string value.
        pub fn exec_arg(arg: &str) -> String {
            let arg = arg.replace('%', "%%");
            let quoted = if arg.is_empty() || arg.chars().any(|ch| " \t\n\"'\\><~|&;$*?#()`".contains(ch)) {
                let mut out = String::from("\"");
                for ch in arg.chars() {
                    if matches!(ch, '"' | '`' | '$' | '\\') {
                        out.push('\\');
                    }
                    out.push(ch);
                }
                out.push('"');
                out
            } else {
                arg
            };
            quoted.replace('\\', "\\\\")
        }

        pub fn entry(program: &Path) -> Option<String> {
            let program = program.to_str().filter(|path| !path.chars().any(char::is_control))?;
            Some(format!(
                "[Desktop Entry]\nType=Application\nName=Runrail\nComment=Keeps schedules and runs going after you log in\nExec={} {LOGIN_FLAG}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
                exec_arg(program)
            ))
        }
    }

    #[cfg(target_os = "windows")]
    mod run_key {
        use std::path::Path;
        use std::process::{Command, Stdio};

        use super::LOGIN_FLAG;

        const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

        pub fn command_value(exe: &Path) -> Option<String> {
            let exe = exe.to_str().filter(|path| !path.is_empty() && !path.chars().any(char::is_control) && !path.contains('"'))?;
            Some(format!("\"{exe}\" {LOGIN_FLAG}"))
        }

        pub fn is_registered(identifier: &str) -> Option<bool> {
            let mut cmd = Command::new("reg.exe");
            cmd.args(["query", RUN_KEY, "/v", identifier])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let output = crate::platform::no_window(&mut cmd).status().ok()?;
            Some(output.success())
        }

        pub fn current_value(identifier: &str) -> Option<String> {
            let mut cmd = Command::new("reg.exe");
            cmd.args(["query", RUN_KEY, "/v", identifier])
                .stdin(Stdio::null())
                .stderr(Stdio::null());
            let output = crate::platform::no_window(&mut cmd).output().ok()?;
            if !output.status.success() {
                return None;
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            stdout.lines().find_map(|line| {
                let after_name = line.trim().strip_prefix(identifier)?.trim_start();
                let rest = after_name.strip_prefix("REG_SZ")?;
                Some(rest.trim().to_string())
            })
        }

        pub fn set(identifier: &str, on: bool) -> Result<(), String> {
            if on {
                let exe = std::env::current_exe().map_err(|_| "Runrail's own path is unknown".to_string())?;
                let data = command_value(&exe).ok_or("Runrail's own path cannot be written in the Run key")?;
                let mut cmd = Command::new("reg.exe");
                cmd.args(["add", RUN_KEY, "/v", identifier, "/t", "REG_SZ", "/d", &data, "/f"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                let status = crate::platform::no_window(&mut cmd)
                    .status()
                    .map_err(|_| "reg.exe could not run".to_string())?;
                if status.success() {
                    Ok(())
                } else {
                    Err("the Windows startup entry could not be written".into())
                }
            } else {
                let mut cmd = Command::new("reg.exe");
                cmd.args(["delete", RUN_KEY, "/v", identifier, "/f"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                let output = crate::platform::no_window(&mut cmd)
                    .status()
                    .map_err(|_| "reg.exe could not run".to_string())?;
                // Deleting a missing value fails with exit code 1; treat absent as already off.
                if output.success() || is_registered(identifier) == Some(false) {
                    Ok(())
                } else {
                    Err("the Windows startup entry could not be removed".into())
                }
            }
        }
    }

    /// Development builds have no login item, except one driven by the end-to-end tests with a home
    /// folder of its own.
    fn installed() -> bool {
        cfg!(not(debug_assertions)) || std::env::var("RUNRAIL_AUTOMATION").as_deref() == Ok("1")
    }

    pub fn status(identifier: &str) -> LoginItem {
        #[cfg(target_os = "macos")]
        if cfg!(not(debug_assertions)) {
            let _ = identifier;
            return mac::status().map_or(LoginItem::Unavailable, from_status);
        }
        #[cfg(target_os = "linux")]
        if installed() {
            return match xdg::folder() {
                Some(folder) if xdg::entry_path(&folder, identifier).is_file() => LoginItem::On,
                Some(_) => LoginItem::Off,
                None => LoginItem::Unavailable,
            };
        }
        #[cfg(target_os = "windows")]
        if installed() {
            return match run_key::is_registered(identifier) {
                Some(true) => LoginItem::On,
                Some(false) => LoginItem::Off,
                None => LoginItem::Unavailable,
            };
        }
        let _ = (identifier, installed);
        LoginItem::Unavailable
    }

    pub fn set(identifier: &str, on: bool) -> Result<LoginItem, String> {
        #[cfg(target_os = "macos")]
        if cfg!(not(debug_assertions)) {
            mac::set(on)?;
            return Ok(status(identifier));
        }
        #[cfg(target_os = "linux")]
        if installed() {
            let folder = xdg::folder().ok_or("the home folder is unknown")?;
            let path = xdg::entry_path(&folder, identifier);
            if on {
                let text = xdg::program().as_deref().and_then(xdg::entry).ok_or("Runrail's own path cannot be written in an autostart entry")?;
                crate::store::write_atomic(&path, text.as_bytes()).map_err(|_| "the autostart entry could not be written")?;
            } else {
                match std::fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(_) => return Err("the autostart entry could not be removed".into()),
                }
            }
            return Ok(status(identifier));
        }
        #[cfg(target_os = "windows")]
        if installed() {
            run_key::set(identifier, on)?;
            return Ok(status(identifier));
        }
        let _ = (identifier, on);
        Err("only the installed app can start at login".into())
    }

    /// An entry written for another copy of the app (a moved AppImage) is written again for this one.
    #[cfg(target_os = "linux")]
    pub fn refresh(identifier: &str) {
        let (Some(folder), Some(program)) = (xdg::folder(), xdg::program()) else { return };
        let path = xdg::entry_path(&folder, identifier);
        if let (Ok(current), Some(text)) = (std::fs::read_to_string(&path), xdg::entry(&program)) {
            if current != text && installed() {
                let _ = crate::store::write_atomic(&path, text.as_bytes());
            }
        }
    }

    /// Updates an existing Windows Run entry if the executable moved.
    #[cfg(target_os = "windows")]
    pub fn refresh(identifier: &str) {
        if !installed() {
            return;
        }
        let (Ok(exe), Some(current)) = (std::env::current_exe(), run_key::current_value(identifier)) else {
            return;
        };
        if let Some(expected) = run_key::command_value(&exe) {
            if current != expected {
                let _ = run_key::set(identifier, true);
            }
        }
    }

    pub fn launched_at_login() -> bool {
        #[cfg(target_os = "macos")]
        return mac::launched_at_login();
        #[cfg(not(target_os = "macos"))]
        std::env::args().skip(1).any(|arg| is_login_flag(&arg))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn every_service_status_has_a_name() {
            assert_eq!([0, 1, 2, 3, 9].map(from_status), [LoginItem::Off, LoginItem::On, LoginItem::NeedsApproval, LoginItem::Off, LoginItem::Unavailable]);
            assert_eq!(serde_json::to_value(LoginItem::NeedsApproval).unwrap(), "needs-approval");
        }

        #[cfg(target_os = "linux")]
        #[test]
        fn the_autostart_entry_starts_this_program_quoted_and_hidden() {
            use std::path::Path;
            let text = xdg::entry(Path::new("/opt/Run Rail/runrail-desktop-web")).unwrap();
            assert!(text.starts_with("[Desktop Entry]\nType=Application\nName=Runrail\n"));
            assert!(text.contains("\nExec=\"/opt/Run Rail/runrail-desktop-web\" --at-login\n"));
            assert!(text.ends_with("X-GNOME-Autostart-enabled=true\n"));
            assert_eq!(xdg::exec_arg("/usr/bin/runrail-desktop-web"), "/usr/bin/runrail-desktop-web");
            assert_eq!(xdg::exec_arg("/home/a/100% $HOME`x`\"q\".AppImage"), "\"/home/a/100%% \\\\$HOME\\\\`x\\\\`\\\\\"q\\\\\".AppImage\"");
            assert_eq!(xdg::exec_arg("/a\\b"), "\"/a\\\\\\\\b\"");
            assert!(xdg::entry(Path::new("/opt/a\nb")).is_none());
            assert_eq!(xdg::entry_path(Path::new("/h/.config/autostart"), "com.runrail.desktop"), Path::new("/h/.config/autostart/com.runrail.desktop.desktop"));
            assert!(is_login_flag("--at-login") && !is_login_flag("--background"));
        }
    }
}
