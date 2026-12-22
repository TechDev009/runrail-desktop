use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{BridgeError, BridgeResult};

pub const MAX_ATTACHMENT_BYTES: usize = 256 * 1024;
pub const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceImage {
    pub data_url: String,
    pub mime: &'static str,
    pub bytes: u64,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub path: String,
    pub name: String,
    pub git: bool,
}

/// Canonicalizes a workspace the renderer names. It must be a folder the person chose as a project
/// (`approvals`), or one inside it.
pub fn resolve_workspace(value: &str) -> BridgeResult<PathBuf> {
    let canonical = canonical_workspace(value)?;
    approvals::check(&canonical)?;
    Ok(canonical)
}

/// Canonicalizes a folder. Must be an existing absolute directory other than `/`.
pub fn canonical_workspace(value: &str) -> BridgeResult<PathBuf> {
    let invalid = |message: &str| BridgeError::new("WORKSPACE_INVALID", message);
    if value.trim().is_empty() || value.len() > 4096 || value.contains('\0') {
        return Err(invalid("workspace path is invalid"));
    }
    let candidate = PathBuf::from(value);
    if !candidate.is_absolute() {
        return Err(invalid("workspace must be an absolute path"));
    }
    // Its own code: a thread whose folder was deleted (a removed worktree) is told so and offered Archive.
    let canonical = candidate
        .canonicalize()
        .map_err(|_| BridgeError::new("WORKSPACE_MISSING", "workspace does not exist"))?;
    if !canonical.is_dir() {
        return Err(invalid("workspace is not a directory"));
    }
    if canonical.parent().is_none() {
        return Err(invalid("workspace root is not allowed"));
    }
    Ok(canonical)
}

/// Creates `relative` under the canonical `root` and returns its real path; `None` when it cannot be
/// made or a link on the way leads out of the root.
pub fn create_dir_inside(root: &Path, relative: &Path) -> Option<PathBuf> {
    let mut dir = root.to_path_buf();
    for part in relative.components() {
        let std::path::Component::Normal(name) = part else { return None };
        dir.push(name);
        match std::fs::create_dir(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return None,
        }
        // Checked before the next part is made, so nothing is created through a link out.
        dir = dir.canonicalize().ok().filter(|real| real.starts_with(root) && real.is_dir())?;
    }
    Some(dir)
}

pub fn inspect(path: &Path) -> WorkspaceInfo {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    WorkspaceInfo {
        path: path.to_string_lossy().into_owned(),
        name,
        git: inside_git(path),
    }
}

fn inside_git(path: &Path) -> bool {
    if path.join(".git").exists() {
        return true;
    }
    // A folder the person picked under Desktop, Documents or Downloads is open to the app, but the
    // folders above it are not: looking in them makes macOS ask for the whole folder.
    !in_private_folder(path, crate::platform::home_dir().as_deref()) && path.ancestors().skip(1).any(|dir| dir.join(".git").exists())
}

/// Whether macOS guards `path` behind its own per-folder permission (Desktop, Documents, Downloads).
#[cfg(target_os = "macos")]
fn in_private_folder(path: &Path, home: Option<&Path>) -> bool {
    home.is_some_and(|home| ["Desktop", "Documents", "Downloads"].iter().any(|name| path.starts_with(home.join(name))))
}

#[cfg(not(target_os = "macos"))]
fn in_private_folder(_path: &Path, _home: Option<&Path>) -> bool {
    false
}

/// Identifiers for engines, sessions, and threads: short, portable, and safe as a directory name.
pub fn valid_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && !value.contains("..")
}

pub fn require_id(value: &str, what: &str) -> BridgeResult<()> {
    if valid_id(value) {
        Ok(())
    } else {
        Err(BridgeError::new("CONTROL_INVALID_INPUT", format!("{what} is invalid")))
    }
}

/// A terminal runs a file or bundle it is handed, and Finder launches it: they are only given a folder.
pub fn opens_as_folder(editor: &str) -> bool {
    matches!(editor, "terminal" | "iterm" | "ghostty" | "finder" | "files" | "gnome-terminal" | "gnome-console" | "ptyxis" | "konsole" | "xfce4-terminal" | "kitty" | "wezterm" | "alacritty")
}

/// The nearest plain folder at or above `target`, up to `root`. A name with an extension is how
/// macOS marks an app or other bundle, so such a folder counts as a file.
pub fn plain_folder(root: &Path, mut target: PathBuf) -> BridgeResult<PathBuf> {
    while target != root && (!target.is_dir() || target.extension().is_some()) {
        let Some(parent) = target.parent() else { break };
        target = parent.to_path_buf();
    }
    if !target.is_dir() || target.extension().is_some() {
        return Err(BridgeError::new("EDITOR_UNSUPPORTED", "this item opens only in an editor"));
    }
    Ok(target)
}

pub fn contained_path(workspace: &str, relative: Option<&str>) -> BridgeResult<PathBuf> {
    let root = resolve_workspace(workspace)?;
    let Some(relative) = relative.filter(|value| !value.is_empty()) else {
        return Ok(root);
    };
    let invalid = || BridgeError::new("WORKSPACE_PATH_INVALID", "path is outside the workspace");
    if relative.len() > 4096 || relative.contains('\0') || PathBuf::from(relative).is_absolute() {
        return Err(invalid());
    }
    let target = root.join(relative).canonicalize().map_err(|_| invalid())?;
    if !target.starts_with(&root) {
        return Err(invalid());
    }
    Ok(target)
}

#[cfg(target_os = "macos")]
pub fn open_in_editor(editor: &str, target: &Path) -> BridgeResult<()> {
    let application = match editor {
        "vscode" => "Visual Studio Code",
        "cursor" => "Cursor",
        "zed" => "Zed",
        "xcode" => "Xcode",
        "terminal" => "Terminal",
        "iterm" => "iTerm",
        "ghostty" => "Ghostty",
        "finder" => "Finder",
        _ => return Err(BridgeError::new("EDITOR_UNSUPPORTED", "editor is not supported")),
    };
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-a")
        .arg(application)
        .arg(target)
        .status()
        .map_err(|_| BridgeError::new("OPEN_FAILED", "could not open the editor"))?;
    if status.success() {
        Ok(())
    } else {
        Err(BridgeError::new("EDITOR_UNAVAILABLE", "editor is not installed"))
    }
}

#[cfg(target_os = "linux")]
pub fn open_in_editor(editor: &str, target: &Path) -> BridgeResult<()> {
    crate::open_in::open(editor, target)
}

#[cfg(target_os = "windows")]
pub fn open_in_editor(editor: &str, target: &Path) -> BridgeResult<()> {
    match editor {
        "finder" | "files" => {
            std::process::Command::new("explorer.exe")
                .arg(target)
                .spawn()
                .map(|_| ())
                .map_err(|_| BridgeError::new("EDITOR_UNAVAILABLE", "File Explorer could not be opened"))
        }
        "terminal" => {
            let dir = if target.is_dir() { target } else { target.parent().unwrap_or(target) };
            let opened = crate::engine::find_on_path("wt")
                .and_then(|wt| std::process::Command::new(wt).arg("-d").arg(dir).spawn().ok());
            if opened.is_some() {
                return Ok(());
            }
            std::process::Command::new("cmd.exe")
                .args(["/C", "start", "", "cmd.exe"])
                .current_dir(dir)
                .spawn()
                .map(|_| ())
                .map_err(|_| BridgeError::new("EDITOR_UNAVAILABLE", "terminal could not be opened"))
        }
        _ => {
            let program = match editor {
                "vscode" => "code",
                "cursor" => "cursor",
                "zed" => "zed",
                _ => return Err(BridgeError::new("EDITOR_UNSUPPORTED", "editor is not supported")),
            };
            let exe = crate::engine::find_on_path(program).unwrap_or_else(|| PathBuf::from(program));
            std::process::Command::new(exe)
                .arg(target)
                .spawn()
                .map(|_| ())
                .map_err(|_| BridgeError::new("EDITOR_UNAVAILABLE", "editor is not installed"))
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub fn open_in_editor(editor: &str, target: &Path) -> BridgeResult<()> {
    let program = match editor {
        "vscode" => "code",
        "cursor" => "cursor",
        "zed" => "zed",
        _ => return Err(BridgeError::new("EDITOR_UNSUPPORTED", "editor is not supported")),
    };
    std::process::Command::new(program)
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|_| BridgeError::new("EDITOR_UNAVAILABLE", "editor is not installed"))
}

pub fn save_attachment(workspace: &str, media_type: &str, data: &[u8]) -> BridgeResult<String> {
    let invalid = |message: &str| BridgeError::new("ATTACHMENT_INVALID", message);
    if data.is_empty() || data.len() > MAX_ATTACHMENT_BYTES {
        return Err(invalid("attachment size is invalid"));
    }
    let extension = match (media_type, detect_image(data)) {
        ("image/png", Some("image/png")) => "png",
        ("image/jpeg", Some("image/jpeg")) => "jpg",
        ("image/gif", Some("image/gif")) => "gif",
        ("image/webp", Some("image/webp")) => "webp",
        _ => return Err(invalid("attachment is not a supported image")),
    };
    let root = resolve_workspace(workspace)?;
    let unavailable = || BridgeError::new("ATTACHMENT_UNAVAILABLE", "attachment could not be saved");
    let dir = create_dir_inside(&root, Path::new(".runrail/attachments")).ok_or_else(unavailable)?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        crate::store::write_atomic(&ignore, b"*\n")?;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or_default();
    let name = format!("{stamp:x}-{:x}.{extension}", std::process::id());
    crate::store::write_atomic(&dir.join(&name), data).map_err(|_| unavailable())?;
    Ok(format!(".runrail/attachments/{name}"))
}

fn detect_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

pub fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        "tif" | "tiff" => Some("image/tiff"),
        "heic" => Some("image/heic"),
        "heif" => Some("image/heif"),
        _ => None,
    }
}

pub fn read_image(workspace: &str, relative: &str) -> BridgeResult<WorkspaceImage> {
    use base64::Engine;
    use std::io::Read;

    let target = contained_path(workspace, Some(relative))?;
    let mime = image_mime_for_path(&target)
        .ok_or_else(|| BridgeError::new("IMAGE_UNSUPPORTED", "this file extension is not a supported image type"))?;
    let meta = std::fs::metadata(&target)
        .map_err(|_| BridgeError::new("IMAGE_READ_FAILED", "could not inspect image file"))?;
    if !meta.is_file() {
        return Err(BridgeError::new("IMAGE_INVALID", "path is not a regular file"));
    }
    if meta.len() > MAX_IMAGE_BYTES as u64 {
        return Err(BridgeError::new("IMAGE_TOO_LARGE", "image exceeds the 10 MB preview limit"));
    }
    let file = std::fs::File::open(&target)
        .map_err(|_| BridgeError::new("IMAGE_READ_FAILED", "could not open image file"))?;
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_IMAGE_BYTES as u64) as usize);
    file.take((MAX_IMAGE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| BridgeError::new("IMAGE_READ_FAILED", "could not read image file"))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(BridgeError::new("IMAGE_TOO_LARGE", "image exceeds the 10 MB preview limit"));
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(WorkspaceImage {
        data_url: format!("data:{mime};base64,{encoded}"),
        mime,
        bytes: bytes.len() as u64,
    })
}

pub fn check_context_ignore(workspace: &Path, path: &str) -> BridgeResult<bool> {
    // The UI's workspace badge deliberately skips some parent directories on macOS.
    // Only skip Git when every ancestor is known to have no repository marker.
    let mut repository = false;
    for dir in workspace.ancestors() {
        if dir.join(".git").try_exists().map_err(|_| {
            BridgeError::new("CONTEXT_IGNORE", "Cannot verify repository boundary")
        })? {
            repository = true;
            break;
        }
    }
    if !repository {
        return Ok(false);
    }
    let mut git = std::process::Command::new("git");
    git.env_clear();
    for key in crate::test_runner::TEST_SAFE_ENV_ALLOWLIST {
        if let Some(value) = std::env::var_os(key) {
            git.env(key, value);
        }
    }
    let status = git.current_dir(workspace)
        .args(["-c", "core.fsmonitor=false", "check-ignore", "-q", "--", path])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    match status.ok().and_then(|s| s.code()) {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(BridgeError::new("CONTEXT_IGNORE", "Cannot verify Git ignore rules")),
    }
}

/// The folders the person chose as projects. Every folder the renderer names is checked against
/// them (`workspace::resolve_workspace`), so the page's own requests point an engine, an editor,
/// or a file write only at a folder the person picked. This bounds mistakes and stale state, not a
/// compromised page, which reaches any folder through an engine's terminal (SECURITY.md).
pub mod approvals {
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};

    use serde_json::{json, Value};

    use crate::error::{BridgeError, BridgeResult};
    use crate::store;

    const FILE: &str = "approved-folders.json";
    const MAX_FOLDERS: usize = 1000;

    static APPROVALS: OnceLock<Approvals> = OnceLock::new();

    pub struct Approvals {
        file: PathBuf,
        own: Vec<PathBuf>,
        folders: Mutex<Vec<PathBuf>>,
    }

    impl Approvals {
        pub fn open(app_data: &Path) -> Approvals {
            Approvals::open_for(app_data, crate::platform::home_dir().as_deref())
        }

        /// `home` is the engines' home folder, where an eval checks out each case (engine `evals/run.ts`).
        fn open_for(app_data: &Path, home: Option<&Path>) -> Approvals {
            let app_data = app_data.canonicalize().unwrap_or_else(|_| app_data.to_path_buf());
            let file = app_data.join(FILE);
            let folders = match std::fs::read(&file) {
                Ok(bytes) => parse(&bytes).unwrap_or_else(|| {
                    let _ = std::fs::rename(&file, app_data.join(format!("{FILE}.corrupt")));
                    let _ = write(&file, &[]);
                    Vec::new()
                }),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    let saved = saved_projects(&app_data);
                    let _ = write(&file, &saved);
                    saved
                }
                Err(_) => Vec::new(),
            };
            let mut own = vec![app_data.join("worktrees"), app_data.join("system").join("workspace")];
            if let Some(home) = home {
                own.push(home.canonicalize().unwrap_or_else(|_| home.to_path_buf()).join(".runrail").join("evals"));
            }
            Approvals { file, own, folders: Mutex::new(folders) }
        }

        /// Whether `canonical` is an approved folder, a folder inside one, or a folder the host made.
        pub fn allows(&self, canonical: &Path) -> bool {
            self.own.iter().any(|own| canonical.starts_with(own))
                || self.folders.lock().is_ok_and(|folders| folders.iter().any(|folder| canonical.starts_with(folder)))
        }

        pub fn approve(&self, canonical: &Path) -> BridgeResult<()> {
            let mut folders = self.folders.lock().map_err(|_| unavailable())?;
            if folders.iter().any(|folder| folder == canonical) {
                return Ok(());
            }
            if folders.len() >= MAX_FOLDERS {
                return Err(BridgeError::new(
                    "WORKSPACE_LIMIT",
                    format!("at most {MAX_FOLDERS} projects can be approved; remove old projects first"),
                ));
            }
            folders.push(canonical.to_path_buf());
            write(&self.file, &folders)
        }
    }

    /// Opens the list for this app's data folder. Called once, before the page loads.
    pub fn init(app_data: &Path) {
        let _ = APPROVALS.set(Approvals::open(app_data));
    }

    pub fn approve(canonical: &Path) -> BridgeResult<()> {
        APPROVALS.get().ok_or_else(unavailable)?.approve(canonical)
    }

    pub fn check(canonical: &Path) -> BridgeResult<()> {
        let allowed = match APPROVALS.get() {
            Some(approvals) => approvals.allows(canonical),
            // Unit tests drive commands without starting the app.
            None => cfg!(test),
        };
        if allowed {
            Ok(())
        } else {
            Err(BridgeError::new("WORKSPACE_NOT_APPROVED", "this folder was not chosen as a project; open it with Add project").with_status(403))
        }
    }

    fn unavailable() -> BridgeError {
        BridgeError::unavailable("WORKSPACE_NOT_APPROVED", "approved folders are unavailable")
    }

    fn parse(bytes: &[u8]) -> Option<Vec<PathBuf>> {
        let value: Value = serde_json::from_slice(bytes).ok()?;
        value["folders"].as_array()?.iter().map(|folder| folder.as_str().map(PathBuf::from).filter(|path| path.is_absolute())).collect()
    }

    fn write(file: &Path, folders: &[PathBuf]) -> BridgeResult<()> {
        let list: Vec<String> = folders.iter().map(|folder| folder.to_string_lossy().into_owned()).collect();
        store::write_atomic(file, json!({ "version": 1, "folders": list }).to_string().as_bytes())
    }

    fn saved_projects(app_data: &Path) -> Vec<PathBuf> {
        let Ok(Some(state)) = store::load(app_data) else {
            return Vec::new();
        };
        let mut folders: Vec<PathBuf> = Vec::new();
        for project in state["projects"].as_array().into_iter().flatten() {
            let Some(path) = project["path"].as_str().map(PathBuf::from).filter(|path| path.is_absolute()) else {
                continue;
            };
            let Some(real) = path.canonicalize().ok().filter(|real| real.is_dir() && real.parent().is_some()) else {
                continue;
            };
            if !folders.contains(&real) && folders.len() < MAX_FOLDERS {
                folders.push(real);
            }
        }
        folders
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn scratch(name: &str) -> PathBuf {
            let dir = std::env::temp_dir().join(format!("runrail-approvals-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir.canonicalize().unwrap()
        }

        #[test]
        fn saved_projects_are_approved_once_and_later_edits_grant_nothing() {
            let root = scratch("grandfather");
            let (data, project, later) = (root.join("data"), root.join("project"), root.join("later"));
            for dir in [&data, &project, &later] {
                std::fs::create_dir_all(dir).unwrap();
            }
            let state = |paths: &[&Path]| json!({ "projects": paths.iter().map(|path| json!({ "path": path })).collect::<Vec<_>>() });
            store::save(&data, &state(&[&project, Path::new("/"), Path::new("relative"), &root.join("missing")])).unwrap();
            let approvals = Approvals::open(&data);
            assert!(approvals.allows(&project));
            assert!(approvals.allows(&project.join("src")), "folders inside a project are part of it");
            assert!(!approvals.allows(Path::new("/")));
            assert!(!approvals.allows(&root));

            store::save(&data, &state(&[&project, &later])).unwrap();
            let reopened = Approvals::open(&data);
            assert!(reopened.allows(&project));
            assert!(!reopened.allows(&later), "a project the page saves afterwards is not approved");
            std::fs::remove_dir_all(&root).unwrap();
        }

        #[test]
        fn a_picked_folder_stays_approved_and_the_hosts_own_folders_need_none() {
            let root = scratch("pick");
            let (data, picked, sibling) = (root.join("data"), root.join("picked"), root.join("picked-not"));
            for dir in [&data, &picked, &sibling] {
                std::fs::create_dir_all(dir).unwrap();
            }
            let approvals = Approvals::open(&data);
            assert!(!approvals.allows(&picked));
            approvals.approve(&picked).unwrap();
            approvals.approve(&picked).unwrap();
            assert!(approvals.allows(&picked));
            assert!(!approvals.allows(&sibling), "a name that only starts the same is another folder");
            assert!(approvals.allows(&data.join("worktrees").join("thread-1")));
            assert!(approvals.allows(&data.join("system").join("workspace")));
            assert!(!approvals.allows(&data), "the data folder itself holds the vault");
            assert!(!approvals.allows(&data.join("threads")));

            let reopened = Approvals::open(&data);
            assert!(reopened.allows(&picked));
            assert_eq!(parse(&std::fs::read(data.join(FILE)).unwrap()).unwrap(), vec![picked]);
            std::fs::remove_dir_all(&root).unwrap();
        }

        #[test]
        fn an_eval_checkout_in_the_engines_home_needs_no_approval() {
            let root = scratch("evals");
            let (data, home) = (root.join("data"), root.join("home"));
            std::fs::create_dir_all(&data).unwrap();
            std::fs::create_dir_all(&home).unwrap();
            let approvals = Approvals::open_for(&data, Some(&home));
            assert!(approvals.allows(&home.join(".runrail").join("evals").join("0123abcd").join("eval-1").join("work").join("ev-1-0")));
            assert!(!approvals.allows(&home.join(".runrail")), "the rest of the engines' folder still needs a pick");
            assert!(!approvals.allows(&home.join(".runrail").join("evals-other")));
            assert!(!approvals.allows(&home));
            assert!(!Approvals::open_for(&data, None).allows(&home.join(".runrail").join("evals").join("x")));
            std::fs::remove_dir_all(&root).unwrap();
        }

        #[test]
        fn a_corrupt_list_is_moved_aside_and_approves_nothing() {
            let root = scratch("corrupt");
            let (data, project) = (root.join("data"), root.join("project"));
            std::fs::create_dir_all(&data).unwrap();
            std::fs::create_dir_all(&project).unwrap();
            store::save(&data, &json!({ "projects": [{ "path": project }] })).unwrap();
            std::fs::write(data.join(FILE), b"{ not json").unwrap();
            let approvals = Approvals::open(&data);
            assert!(!approvals.allows(&project), "a broken list does not fall back to the saved projects");
            assert!(data.join(format!("{FILE}.corrupt")).exists());
            assert!(!Approvals::open(&data).allows(&project), "nor on the start after");
            std::fs::remove_dir_all(&root).unwrap();
        }
    }
}

/// A project's `AGENTS.md`: the instructions every engine started in the project reads. The
/// renderer names the project folder; the host fixes the file name, refuses links and anything
/// but a plain file, and bounds the text to what the engine will read.
pub mod instructions {
    use std::fs;
    use std::io::Write;
    use std::path::Path;

    use serde::Serialize;

    use crate::error::{BridgeError, BridgeResult};
    use crate::workspace::resolve_workspace;

    pub const INSTRUCTIONS_FILE: &str = "AGENTS.md";
    /// The engine reads at most this much of a context file.
    pub const MAX_INSTRUCTIONS_BYTES: usize = 256 * 1024;

    #[derive(Debug, Serialize, Clone, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct ProjectInstructions {
        pub exists: bool,
        pub text: String,
        /// The project also has a `CLAUDE.md`, which the engine reads as well.
        pub claude_file: bool,
    }

    fn invalid(message: &str) -> BridgeError {
        BridgeError::invalid("INSTRUCTIONS_INVALID", message)
    }

    fn unavailable() -> BridgeError {
        BridgeError::unavailable("INSTRUCTIONS_UNAVAILABLE", "project instructions could not be read or saved")
    }

    /// A path that exists must be a plain file; a link could point the write outside the project.
    fn plain_file(path: &Path) -> BridgeResult<bool> {
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.file_type().is_file() => Ok(true),
            Ok(_) => Err(invalid("AGENTS.md is a link or a folder; edit it in your editor")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(unavailable()),
        }
    }

    pub fn read(workspace: &str) -> BridgeResult<ProjectInstructions> {
        let root = resolve_workspace(workspace)?;
        let path = root.join(INSTRUCTIONS_FILE);
        let claude_file = root.join("CLAUDE.md").is_file();
        if !plain_file(&path)? {
            return Ok(ProjectInstructions { exists: false, text: String::new(), claude_file });
        }
        let bytes = fs::read(&path).map_err(|_| unavailable())?;
        if bytes.len() > MAX_INSTRUCTIONS_BYTES {
            return Err(invalid("AGENTS.md is larger than the agent reads; edit it in your editor"));
        }
        let text = String::from_utf8(bytes).map_err(|_| invalid("AGENTS.md is not text"))?;
        Ok(ProjectInstructions { exists: true, text, claude_file })
    }

    pub fn write(workspace: &str, text: &str) -> BridgeResult<ProjectInstructions> {
        if text.len() > MAX_INSTRUCTIONS_BYTES {
            return Err(invalid("instructions are longer than the agent reads"));
        }
        if text.contains('\0') {
            return Err(invalid("instructions are not text"));
        }
        let root = resolve_workspace(workspace)?;
        let path = root.join(INSTRUCTIONS_FILE);
        let existed = plain_file(&path)?;
        let (temp, mut file) = crate::store::create_temp(&root, INSTRUCTIONS_FILE).map_err(|_| unavailable())?;
        let result = (|| -> std::io::Result<()> {
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            // An existing file keeps its mode; a new one is readable like any file in a repository.
            let permissions = if existed { fs::metadata(&path)?.permissions() } else { default_permissions(&file)? };
            fs::set_permissions(&temp, permissions)?;
            fs::rename(&temp, &path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
            return Err(unavailable());
        }
        read(workspace)
    }

    #[cfg(unix)]
    fn default_permissions(_file: &fs::File) -> std::io::Result<fs::Permissions> {
        use std::os::unix::fs::PermissionsExt;
        Ok(fs::Permissions::from_mode(0o644))
    }

    #[cfg(not(unix))]
    fn default_permissions(file: &fs::File) -> std::io::Result<fs::Permissions> {
        Ok(file.metadata()?.permissions())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn temp_dir(name: &str) -> std::path::PathBuf {
            let dir = std::env::temp_dir().join(format!("runrail-desktop-instructions-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            dir.canonicalize().unwrap()
        }

        #[test]
        fn reads_writes_and_keeps_the_mode() {
            let dir = temp_dir("round");
            let workspace = dir.to_str().unwrap();
            assert_eq!(read(workspace).unwrap(), ProjectInstructions { exists: false, text: String::new(), claude_file: false });
            let saved = write(workspace, "Use pnpm.\n").unwrap();
            assert!(saved.exists);
            assert_eq!(fs::read_to_string(dir.join("AGENTS.md")).unwrap(), "Use pnpm.\n");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(dir.join("AGENTS.md")).unwrap().permissions().mode() & 0o777, 0o644);
                fs::set_permissions(dir.join("AGENTS.md"), fs::Permissions::from_mode(0o640)).unwrap();
                write(workspace, "Use bun.\n").unwrap();
                assert_eq!(fs::metadata(dir.join("AGENTS.md")).unwrap().permissions().mode() & 0o777, 0o640);
            }
            fs::write(dir.join("CLAUDE.md"), "x").unwrap();
            assert!(read(workspace).unwrap().claude_file);
            assert!(!fs::read_dir(&dir).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
            let _ = fs::remove_dir_all(&dir);
        }

        #[test]
        fn refuses_links_large_text_and_bad_folders() {
            let dir = temp_dir("refuse");
            let workspace = dir.to_str().unwrap();
            assert!(write(workspace, &"x".repeat(MAX_INSTRUCTIONS_BYTES + 1)).is_err());
            assert!(write(workspace, "a\0b").is_err());
            assert!(write("relative/path", "x").is_err());
            assert!(read("/").is_err());
            #[cfg(unix)]
            {
                let outside = temp_dir("outside");
                fs::write(outside.join("target.md"), "secret").unwrap();
                std::os::unix::fs::symlink(outside.join("target.md"), dir.join("AGENTS.md")).unwrap();
                assert!(read(workspace).is_err());
                assert!(write(workspace, "overwrite").is_err());
                assert_eq!(fs::read_to_string(outside.join("target.md")).unwrap(), "secret");
                let _ = fs::remove_dir_all(&outside);
            }
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

/// New apps from a starter, made by the engine's `runrail new` (the README's Nifra in Runrail): the
/// host runs it so the page never names a folder to write, and approves only the folder it made.
pub mod starters {
    use serde_json::{json, Value};

    use crate::error::{BridgeError, BridgeResult};

    pub const STARTERS: [&str; 4] = ["nifra", "vite", "next", "empty"];

    /// How long a starter may take: the creator, then the install, on a slow connection.
    pub const CREATE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(16 * 60);

    /// npm's rule for a package name, which every creator applies to the folder name.
    pub fn valid_app_name(name: &str) -> bool {
        let mut bytes = name.bytes();
        name.len() <= 214
            && bytes.next().is_some_and(|first| first.is_ascii_lowercase() || first.is_ascii_digit())
            && bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'_' | b'-'))
    }

    pub fn check_request(name: &str, starter: &str) -> BridgeResult<()> {
        if !valid_app_name(name) {
            return Err(BridgeError::new("STARTER_NAME_INVALID", "an app name uses lowercase letters, digits, \".\", \"_\", and \"-\", starting with a letter or digit"));
        }
        if !STARTERS.contains(&starter) {
            return Err(BridgeError::new("STARTER_UNKNOWN", "unknown starter"));
        }
        Ok(())
    }

    /// The engine's one JSON result: the last line of its output that parses as an object.
    pub fn result_of(stdout: &[u8]) -> BridgeResult<Value> {
        String::from_utf8_lossy(stdout)
            .lines()
            .rev()
            .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok().filter(Value::is_object))
            .ok_or_else(|| BridgeError::new("STARTER_FAILED", "the engine gave no result"))
    }

    /// A failure as the page shows it, with only the fields the engine is known to send.
    pub fn failure_of(result: &Value) -> Value {
        let text = |key: &str, max: usize| result.get(key).and_then(Value::as_str).map(|value| value.chars().take(max).collect::<String>());
        json!({
            "ok": false,
            "code": text("code", 64).unwrap_or_else(|| "STARTER_FAILED".into()),
            "message": text("message", 500).unwrap_or_else(|| "the app could not be created".into()),
            "output": text("output", 16 * 1024),
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn names_follow_the_package_name_rule() {
            for name in ["shop", "my-app", "app.v2", "a_b", "9lives"] {
                assert!(valid_app_name(name), "{name}");
            }
            for name in ["", "My-App", "-app", ".app", "my app", "app/x", "../x"] {
                assert!(!valid_app_name(name), "{name}");
            }
            assert!(!valid_app_name(&"a".repeat(215)));
        }

        #[test]
        fn only_known_starters_are_run() {
            assert!(check_request("shop", "nifra").is_ok());
            assert_eq!(check_request("shop", "rails").unwrap_err().code, "STARTER_UNKNOWN");
            assert_eq!(check_request("Shop", "vite").unwrap_err().code, "STARTER_NAME_INVALID");
        }

        #[test]
        fn reads_the_last_json_line_and_keeps_known_failure_fields() {
            let result = result_of(b"Installing\n{\"ok\":false,\"code\":\"STARTER_TARGET_EXISTS\",\"message\":\"shop already exists\",\"extra\":1}\n").unwrap();
            let failure = failure_of(&result);
            assert_eq!(failure["code"], "STARTER_TARGET_EXISTS");
            assert_eq!(failure["message"], "shop already exists");
            assert!(failure.get("extra").is_none());
            assert!(result_of(b"no json here").is_err());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_strict() {
        assert!(valid_id("thread-01H.abc_x"));
        assert!(!valid_id(""));
        assert!(!valid_id("-lead"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a..b"));
        assert!(!valid_id(&"a".repeat(65)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn private_folders_are_not_searched_above_the_project() {
        let home = Path::new("/Users/someone");
        assert!(in_private_folder(Path::new("/Users/someone/Desktop/apps/app"), Some(home)));
        assert!(in_private_folder(Path::new("/Users/someone/Documents"), Some(home)));
        assert!(!in_private_folder(Path::new("/Users/someone/code/app"), Some(home)));
        assert!(!in_private_folder(Path::new("/Users/someone/Desktop/app"), None));
    }

    #[test]
    fn workspace_rules() {
        assert!(canonical_workspace("relative").is_err());
        let root = std::env::current_dir()
            .unwrap()
            .ancestors()
            .last()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(canonical_workspace(&root).unwrap_err().code, "WORKSPACE_INVALID");
        let dir = std::env::temp_dir();
        let missing = dir.join(format!("runrail-missing-workspace-{}", std::process::id()));
        assert_eq!(
            canonical_workspace(&missing.to_string_lossy()).unwrap_err().code,
            "WORKSPACE_MISSING"
        );
        let resolved = canonical_workspace(dir.to_str().unwrap()).unwrap();
        assert!(resolved.is_absolute());
        assert_eq!(inspect(&resolved).path, resolved.to_string_lossy());
    }

    #[test]
    fn context_ignore_checks_parent_repository_and_fails_closed() {
        let root = std::env::temp_dir().join(format!("rr-ignore-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let child = root.join("nested");
        std::fs::create_dir(&child).unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).status().unwrap().success());
        std::fs::write(root.join(".gitignore"), "/nested/private.txt\n").unwrap();
        assert!(check_context_ignore(&child, "private.txt").unwrap());
        assert!(!check_context_ignore(&child, "public.ts").unwrap());
        std::fs::write(child.join(".git"), "invalid").unwrap();
        assert!(check_context_ignore(&child, "private.txt").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_attachment_is_never_written_through_a_link_out_of_the_workspace() {
        let root = std::env::temp_dir().join(format!("runrail-desktop-attachment-link-{}", std::process::id()));
        let outside = root.join("outside");
        let project = root.join("project");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        std::os::unix::fs::symlink(&outside, project.join(".runrail")).unwrap();
        let png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
        assert!(save_attachment(&project.to_string_lossy(), "image/png", &png).is_err());
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn contained_paths_stay_inside_the_workspace() {
        let root = std::env::temp_dir().join(format!("runrail-desktop-contained-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.ts"), b"").unwrap();
        let workspace = root.to_string_lossy().into_owned();
        assert!(contained_path(&workspace, None).is_ok());
        assert!(contained_path(&workspace, Some("src/a.ts")).unwrap().ends_with("src/a.ts"));
        assert!(contained_path(&workspace, Some("../")).is_err());
        assert!(contained_path(&workspace, Some("/etc/hosts")).is_err());
        assert!(contained_path(&workspace, Some("missing")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn terminals_and_finder_are_only_given_a_plain_folder() {
        let root = std::env::temp_dir().join(format!("runrail-desktop-open-in-{}", std::process::id()));
        std::fs::create_dir_all(root.join("src/Evil.app/Contents")).unwrap();
        std::fs::write(root.join("src/run.command"), b"#!/bin/sh\n").unwrap();
        let root = root.canonicalize().unwrap();
        let workspace = root.to_string_lossy().into_owned();
        let folder = |relative: &str| plain_folder(&root, contained_path(&workspace, Some(relative)).unwrap()).unwrap();
        assert_eq!(folder("src/run.command"), root.join("src"));
        assert_eq!(folder("src/Evil.app"), root.join("src"));
        assert_eq!(folder("src/Evil.app/Contents"), root.join("src/Evil.app/Contents"));
        assert_eq!(folder("src"), root.join("src"));
        assert!(opens_as_folder("terminal") && opens_as_folder("iterm") && opens_as_folder("ghostty") && opens_as_folder("finder"));
        assert!(opens_as_folder("files") && opens_as_folder("konsole") && opens_as_folder("kitty"));
        assert!(!opens_as_folder("vscode") && !opens_as_folder("idea"));
        let bundle = root.join("src/Evil.app");
        assert!(plain_folder(&bundle, bundle.clone()).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn attachments_are_typed_and_contained() {
        let root = std::env::temp_dir().join(format!("runrail-desktop-attach-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let workspace = root.to_string_lossy().into_owned();
        let png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
        let relative = save_attachment(&workspace, "image/png", &png).unwrap();
        assert!(relative.starts_with(".runrail/attachments/") && relative.ends_with(".png"));
        assert!(root.join(&relative).exists());
        assert!(root.join(".runrail/attachments/.gitignore").exists());
        assert!(save_attachment(&workspace, "image/jpeg", &png).is_err());
        assert!(save_attachment(&workspace, "image/png", b"not an image").is_err());
        assert!(save_attachment(&workspace, "image/png", &vec![0x89; MAX_ATTACHMENT_BYTES + 1]).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn read_image_is_typed_bounded_and_contained() {
        let root = std::env::temp_dir().join(format!("runrail-desktop-read-image-{}", std::process::id()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
        std::fs::write(root.join("assets/logo.png"), png).unwrap();
        std::fs::write(root.join("assets/icon.SVG"), b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").unwrap();
        std::fs::write(root.join("assets/note.txt"), b"not an image").unwrap();
        let workspace = root.to_string_lossy().into_owned();

        let img = read_image(&workspace, "assets/logo.png").unwrap();
        assert_eq!(img.mime, "image/png");
        assert_eq!(img.bytes, png.len() as u64);
        assert!(img.data_url.starts_with("data:image/png;base64,"));

        let svg = read_image(&workspace, "assets/icon.SVG").unwrap();
        assert_eq!(svg.mime, "image/svg+xml");
        assert!(svg.data_url.starts_with("data:image/svg+xml;base64,"));

        assert_eq!(read_image(&workspace, "assets/note.txt").unwrap_err().code, "IMAGE_UNSUPPORTED");
        assert_eq!(read_image(&workspace, "../outside.png").unwrap_err().code, "WORKSPACE_PATH_INVALID");
        assert_eq!(read_image(&workspace, "assets").unwrap_err().code, "IMAGE_UNSUPPORTED");

        let huge_path = root.join("assets/huge.png");
        std::fs::File::create(&huge_path).unwrap().set_len((MAX_IMAGE_BYTES + 1) as u64).unwrap();
        assert_eq!(read_image(&workspace, "assets/huge.png").unwrap_err().code, "IMAGE_TOO_LARGE");

        let _ = std::fs::remove_dir_all(&root);
    }
}
