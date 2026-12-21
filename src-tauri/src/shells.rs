//! The login shells this system lists in `/etc/shells` on Unix, or installed standard shells on
//! Windows, for the terminal shell setting. A shell the renderer names is used only if it is one
//! of them, so the setting cannot start any arbitrary program.

use std::path::Path;

#[cfg(any(unix, test))]
use std::fs;

#[cfg(unix)]
const SHELLS_FILE: &str = "/etc/shells";

pub fn list() -> Vec<String> {
    #[cfg(unix)]
    {
        list_from(Path::new(SHELLS_FILE))
    }
    #[cfg(windows)]
    {
        let system_root = std::env::var("SystemRoot")
            .ok()
            .or_else(|| std::env::var("WINDIR").ok());
        let program_files = std::env::var("ProgramFiles").ok();
        let program_files_x86 = std::env::var("ProgramFiles(x86)").ok();
        let local_app_data = std::env::var("LOCALAPPDATA").ok();
        list_windows_from(
            system_root.as_deref(),
            program_files.as_deref(),
            program_files_x86.as_deref(),
            local_app_data.as_deref(),
            |candidate| Path::new(candidate).is_file(),
        )
    }
    #[cfg(not(any(unix, windows)))]
    {
        Vec::new()
    }
}

#[cfg(any(unix, test))]
fn list_from(file: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let mut shells: Vec<String> = Vec::new();
    for line in text.lines().take(256).map(str::trim) {
        if line.starts_with('/')
            && line.len() <= 256
            && !line.contains('\0')
            && Path::new(line).is_file()
            && !shells.iter().any(|shell| shell == line)
        {
            shells.push(line.to_string());
        }
    }
    shells
}

#[cfg(any(windows, test))]
fn valid_windows_root(value: Option<&str>, fallback: Option<&str>) -> Option<String> {
    let raw = value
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
}

#[cfg(any(windows, test))]
fn list_windows_from(
    system_root: Option<&str>,
    program_files: Option<&str>,
    program_files_x86: Option<&str>,
    local_app_data: Option<&str>,
    mut exists: impl FnMut(&str) -> bool,
) -> Vec<String> {
    let system_root = valid_windows_root(system_root, Some(r"C:\Windows"));
    let program_files = valid_windows_root(program_files, Some(r"C:\Program Files"));
    let program_files_x86 = valid_windows_root(program_files_x86, Some(r"C:\Program Files (x86)"));
    let local_app_data = valid_windows_root(local_app_data, None);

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

    let mut shells: Vec<String> = Vec::new();
    for candidate in candidates {
        if candidate.len() > 256 || candidate.contains('\0') {
            continue;
        }
        if shells
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&candidate))
        {
            continue;
        }
        if exists(&candidate) {
            shells.push(candidate);
        }
    }
    shells
}

#[cfg(any(windows, test))]
fn windows_shell_matches(listed: &str, candidate: &str) -> bool {
    if candidate.is_empty()
        || candidate.len() > 256
        || candidate.contains('\0')
        || candidate.chars().any(char::is_control)
    {
        return false;
    }
    listed.eq_ignore_ascii_case(&candidate.replace('/', "\\"))
}

pub fn is_login_shell(path: &str) -> bool {
    #[cfg(windows)]
    {
        list()
            .iter()
            .any(|shell| windows_shell_matches(shell, path))
    }
    #[cfg(not(windows))]
    {
        list().iter().any(|shell| shell == path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn keeps_existing_absolute_paths_once() {
        let dir = std::env::temp_dir().join(format!("runrail-desktop-shells-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("shells");
        let zsh = dir.join("zsh");
        fs::write(&zsh, "").unwrap();
        let zsh = zsh.to_string_lossy().into_owned();
        fs::write(&file, format!("# comment\n/bin/sh\n/bin/sh\n  {zsh} \nrelative\n/no/such/shell\n")).unwrap();
        assert_eq!(list_from(&file), vec!["/bin/sh".to_string(), zsh]);
        assert!(list_from(&dir.join("missing")).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn windows_allowlist_discovers_installed_shells_and_matches_case_insensitively() {
        let present = [
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            r"C:\Windows\System32\cmd.exe",
            r"C:\Program Files\Git\bin\bash.exe",
        ];
        let shells = list_windows_from(
            Some(r"C:\Windows"),
            Some(r"C:\Program Files"),
            Some(r"C:\Program Files (x86)"),
            None,
            |candidate| present.iter().any(|item| item.eq_ignore_ascii_case(candidate)),
        );
        assert_eq!(
            shells,
            vec![
                r"C:\Program Files\PowerShell\7\pwsh.exe".to_string(),
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe".to_string(),
                r"C:\Windows\System32\cmd.exe".to_string(),
                r"C:\Program Files\Git\bin\bash.exe".to_string(),
            ]
        );
        assert!(shells
            .iter()
            .any(|shell| windows_shell_matches(shell, "c:/program files/powershell/7/pwsh.exe")));
        assert!(!shells
            .iter()
            .any(|shell| windows_shell_matches(shell, r"C:\Windows\System32\calc.exe")));
    }
}
