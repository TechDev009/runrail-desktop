//! Shared cross-platform path, environment, and executable resolution helpers.
//!
//! Keeps `HOME`/`USERPROFILE` lookup, Windows `PATHEXT` (`.exe`, `.cmd`, `.bat`, `.com`) probing,
//! and standard vendor install locations in one place instead of repeating Unix assumptions
//! across modules.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// Returns the current user's absolute home directory (`HOME` on Unix; `USERPROFILE`, then
/// `HOMEDRIVE` + `HOMEPATH`, then `HOME` on Windows).
pub fn home_dir() -> Option<PathBuf> {
    home_dir_from(|name| std::env::var_os(name), cfg!(windows))
}

fn home_dir_from(
    get_env: impl Fn(&str) -> Option<std::ffi::OsString>,
    is_windows: bool,
) -> Option<PathBuf> {
    let valid = |value: std::ffi::OsString| {
        let path = PathBuf::from(value);
        path.is_absolute().then_some(path)
    };
    if is_windows {
        if let Some(profile) = get_env("USERPROFILE").and_then(valid) {
            return Some(profile);
        }
        if let (Some(drive), Some(path)) = (get_env("HOMEDRIVE"), get_env("HOMEPATH")) {
            let mut combined = drive;
            combined.push(path);
            if let Some(home) = valid(combined) {
                return Some(home);
            }
        }
    }
    get_env("HOME").and_then(valid)
}

/// Common Windows install roots (`ProgramFiles`, `ProgramFiles(x86)`, `LocalAppData`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_install_dirs() -> Vec<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .collect()
}

/// Parses a Windows `PATHEXT` value into lowercase dotted extensions, falling back to the
/// standard Windows defaults when unset or empty.
fn pathext_entries(pathext: Option<&OsStr>) -> Vec<String> {
    let raw = pathext
        .and_then(OsStr::to_str)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(".COM;.EXE;.BAT;.CMD");
    let mut out = Vec::new();
    for entry in raw.split(';') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let normalized = if trimmed.starts_with('.') {
            trimmed.to_ascii_lowercase()
        } else {
            format!(".{}", trimmed.to_ascii_lowercase())
        };
        if !out.contains(&normalized) {
            out.push(normalized);
        }
    }
    out
}

/// Candidate file names for `name` inside a single `PATH` directory. On Windows, appends
/// `PATHEXT` extensions (so `.cmd`/`.bat` shims for npm CLIs resolve too) unless `name` already
/// carries a known extension.
fn executable_candidates(name: &str, pathext: Option<&OsStr>, is_windows: bool) -> Vec<String> {
    if !is_windows {
        return vec![name.to_string()];
    }
    let extensions = pathext_entries(pathext);
    let lower = name.to_ascii_lowercase();
    let has_known_ext = extensions.iter().any(|ext| lower.ends_with(ext));
    if has_known_ext {
        return vec![name.to_string()];
    }
    let mut candidates = extensions
        .into_iter()
        .map(|ext| format!("{name}{ext}"))
        .collect::<Vec<_>>();
    candidates.push(name.to_string());
    candidates
}

/// Finds `name` inside a supplied `PATH` string, honoring `PATHEXT` on Windows.
pub fn find_on_path_in(name: &str, path: &OsStr) -> Option<PathBuf> {
    let pathext = std::env::var_os("PATHEXT");
    find_executable_in_path(name, path, pathext.as_deref(), cfg!(windows), |candidate| {
        candidate.is_file()
    })
}

fn find_executable_in_path(
    name: &str,
    path: &OsStr,
    pathext: Option<&OsStr>,
    is_windows: bool,
    is_file: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if name.is_empty() {
        return None;
    }
    let candidates = executable_candidates(name, pathext, is_windows);
    for dir in std::env::split_paths(path) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for candidate in &candidates {
            let full = dir.join(candidate);
            if is_file(&full) {
                return Some(full);
            }
        }
    }
    None
}

/// Returns `name` with `.exe` appended on Windows (when not already present).
pub fn executable_name(name: &str) -> String {
    if cfg!(windows) && !name.to_ascii_lowercase().ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Suppresses console window flashes when a Windows GUI process spawns a helper CLI.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn no_window(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Well-known Tailscale CLI install locations for the current OS.
pub fn tailscale_candidates() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        vec![
            PathBuf::from("/usr/local/bin/tailscale"),
            PathBuf::from("/opt/homebrew/bin/tailscale"),
            PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
        ]
    }
    #[cfg(target_os = "windows")]
    {
        let mut dirs = windows_install_dirs();
        dirs.push(PathBuf::from(r"C:\Program Files"));
        dirs.into_iter()
            .map(|dir| dir.join("Tailscale").join("tailscale.exe"))
            .collect()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![
            PathBuf::from("/usr/bin/tailscale"),
            PathBuf::from("/usr/local/bin/tailscale"),
            PathBuf::from("/snap/bin/tailscale"),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};
    use std::ffi::OsString;

    fn env_map(pairs: &[(&str, &str)]) -> HashMap<String, OsString> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), OsString::from(v)))
            .collect()
    }

    #[test]
    fn home_dir_uses_home_on_unix_and_userprofile_on_windows() {
        let alice = if cfg!(windows) {
            r"C:\Users\alice"
        } else {
            "/Users/alice"
        };
        let bob = if cfg!(windows) {
            r"C:\Users\bob"
        } else {
            "/Users/bob"
        };
        let carol = if cfg!(windows) {
            r"C:\Users\carol"
        } else {
            "/Users/carol"
        };
        let ignored = if cfg!(windows) {
            r"C:\ignored"
        } else {
            "/ignored"
        };
        let unix = env_map(&[("HOME", alice)]);
        assert_eq!(
            home_dir_from(|k| unix.get(k).cloned(), false),
            Some(PathBuf::from(alice))
        );

        let relative = env_map(&[("HOME", "relative/home")]);
        assert_eq!(home_dir_from(|k| relative.get(k).cloned(), false), None);

        let win_profile = env_map(&[("USERPROFILE", bob), ("HOME", ignored)]);
        assert_eq!(
            home_dir_from(|k| win_profile.get(k).cloned(), true),
            Some(PathBuf::from(bob))
        );

        let win_fallback = env_map(&[("HOME", carol)]);
        assert_eq!(
            home_dir_from(|k| win_fallback.get(k).cloned(), true),
            Some(PathBuf::from(carol))
        );
    }

    #[test]
    fn executable_candidates_honor_pathext_on_windows_only() {
        assert_eq!(
            executable_candidates("claude", Some(OsStr::new(".EXE;.CMD;.BAT")), true),
            vec!["claude.exe", "claude.cmd", "claude.bat", "claude"]
        );
        assert_eq!(
            executable_candidates("tailscale.exe", Some(OsStr::new(".EXE;.CMD")), true),
            vec!["tailscale.exe"]
        );
        assert_eq!(
            executable_candidates("claude", Some(OsStr::new(".EXE;.CMD")), false),
            vec!["claude"]
        );
        assert_eq!(
            executable_candidates("codex", None, true),
            vec!["codex.com", "codex.exe", "codex.bat", "codex.cmd", "codex"]
        );
    }

    #[test]
    fn find_executable_in_path_finds_windows_cmd_shims() {
        let existing: HashSet<PathBuf> = [
            PathBuf::from("/npm-global/claude.cmd"),
            PathBuf::from("/bin/git"),
        ]
        .into_iter()
        .collect();
        let path = std::env::join_paths(["/empty", "/npm-global", "/bin"]).unwrap();
        assert_eq!(
            find_executable_in_path(
                "claude",
                &path,
                Some(OsStr::new(".EXE;.CMD;.BAT")),
                true,
                |p| existing.contains(p)
            ),
            Some(PathBuf::from("/npm-global/claude.cmd"))
        );
        assert_eq!(
            find_executable_in_path("git", &path, None, false, |p| existing.contains(p)),
            Some(PathBuf::from("/bin/git"))
        );
        assert_eq!(
            find_executable_in_path("missing", &path, None, true, |p| existing.contains(p)),
            None
        );
        assert_eq!(
            find_executable_in_path("", &path, None, true, |p| existing.contains(p)),
            None
        );
    }
}
