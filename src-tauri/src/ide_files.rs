use crate::{
    error::{BridgeError, BridgeResult},
    fcg::is_sensitive_path,
    workspace::resolve_workspace,
};
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 256 * 1024;
const MAX_MATCHES: usize = 2000;

fn invalid(message: &str) -> BridgeError {
    BridgeError::new("IDE_FILES", message)
}

fn allowed(name: &str) -> bool {
    !name.is_empty() && name.trim() == name && !name.ends_with('.')
        && !name.contains([':', '/', '\\'])
        && !name.chars().any(|c| c.is_control() || matches!(c, '\u{200e}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        && !matches!(name.to_ascii_lowercase().as_str(), ".git" | ".runrail" | ".hg" | ".svn")
        && !is_sensitive_path(name)
}

pub(crate) fn checkout(raw: &str) -> BridgeResult<PathBuf> {
    let root = resolve_workspace(raw)?;
    // Approved projects also authorize subdirectories. A protected folder cannot itself become the root.
    for dir in root.ancestors().filter_map(Path::file_name) {
        let name = dir.to_string_lossy();
        if matches!(
            name.to_ascii_lowercase().as_str(),
            ".git" | ".runrail" | ".hg" | ".svn"
        ) || is_sensitive_path(&name)
        {
            return Err(invalid("This folder is protected."));
        }
    }
    Ok(root)
}

pub(crate) fn checked(root: &Path, relative: &str, create: bool) -> BridgeResult<PathBuf> {
    let mut path = root.to_path_buf();
    if relative.len() > 1024 || !relative.split('/').all(allowed) {
        return Err(invalid("Choose a valid, unprotected workspace path."));
    }
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let leaf = parts.peek().is_none();
        match path.symlink_metadata() {
            Err(e) if create && leaf && e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(path)
            }
            Err(_) => return Err(invalid("The file or parent folder is unavailable.")),
            Ok(_) if create && leaf => return Err(invalid("That name is already taken.")),
            Ok(meta) => {
                if !(meta.is_dir() || leaf && meta.is_file())
                    || !path.canonicalize().is_ok_and(|p| p.starts_with(root))
                    || (meta.is_dir() && path.join(".git").exists())
                {
                    return Err(invalid(
                        "Links, nested repositories and special files are protected.",
                    ));
                }
            }
        }
    }
    Ok(path)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    File { path: String },
    Folder { path: String },
    Move { path: String, to: String },
    Delete { path: String },
}

fn change_path(root: &Path, change: Change) -> BridgeResult<()> {
    let result = match change {
        Change::File { path } => fs::File::create_new(checked(root, &path, true)?).map(drop),
        Change::Folder { path } => fs::create_dir(checked(root, &path, true)?),
        Change::Move { path, to } => {
            let src = checked(root, &path, false)?;
            let dst = checked(root, &to, true)?;
            if dst.starts_with(&src) {
                return Err(invalid("A folder cannot be moved into itself."));
            }
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            {
                use rustix::fs::{renameat_with, RenameFlags, CWD};
                renameat_with(CWD, src, CWD, dst, RenameFlags::NOREPLACE)
                    .map_err(std::io::Error::from)
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            fs::rename(src, dst)
        }
        Change::Delete { path } => {
            return trash::delete(checked(root, &path, false)?)
                .map_err(|_| invalid("Could not move this item to the Trash."));
        }
    };
    result.map_err(|err| invalid(&err.to_string()))
}

#[tauri::command]
pub async fn ide_change(root: String, change: Change) -> BridgeResult<()> {
    tauri::async_runtime::spawn_blocking(move || change_path(&checkout(&root)?, change))
        .await
        .map_err(|_| invalid("File operation failed."))?
}

#[derive(Serialize)]
struct Hit {
    line: usize,
    start: usize,
    end: usize,
    before: String,
    matched: String,
    after: String,
}

#[derive(Serialize)]
struct Matches {
    path: String,
    digest: String,
    hits: Vec<Hit>,
}

#[derive(Serialize, Default)]
pub struct Search {
    files: Vec<Matches>,
    skipped: usize,
    truncated: bool,
}

fn search(root: &Path, query: &str, match_case: bool) -> BridgeResult<Search> {
    if query.is_empty() || query.len() > 1024 || query.contains(['\n', '\r', '\0']) {
        return Err(invalid("Enter a single line of text to find."));
    }
    let pattern = RegexBuilder::new(&regex::escape(query))
        .case_insensitive(!match_case)
        .build()
        .map_err(|_| invalid("Could not search for this text."))?;
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .parents(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            entry.depth() == 0
                || entry.file_name().to_str().is_some_and(|name| {
                    allowed(name)
                        && !(entry.file_type().is_some_and(|t| t.is_dir())
                            && (matches!(
                                name,
                                "node_modules" | "target" | ".venv" | "__pycache__"
                            ) || entry.path().join(".git").exists()))
                })
        })
        .build();
    let mut result = Search::default();
    let mut remaining = MAX_MATCHES;
    let mut bytes = 0;
    let mut text = String::new();
    for (index, item) in walker.enumerate() {
        if index >= 100_000 || bytes >= 512 * 1024 * 1024 {
            result.truncated = true;
            break;
        }
        let Ok(entry) = item else {
            result.skipped += 1;
            continue;
        };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(path) = entry.path().strip_prefix(root).ok().and_then(Path::to_str) else {
            continue;
        };
        let path = path.replace(std::path::MAIN_SEPARATOR, "/");
        if path.len() > 1024 || !entry.metadata().is_ok_and(|m| m.len() <= MAX_BYTES) {
            result.skipped += 1;
            continue;
        }
        text.clear();
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        if options
            .open(entry.path())
            .and_then(|f| f.take(MAX_BYTES + 1).read_to_string(&mut text))
            .is_err()
            || text.len() as u64 > MAX_BYTES
            || text.contains('\0')
        {
            result.skipped += 1;
            continue;
        }
        bytes += text.len();
        let mut hits = Vec::new();
        let mut line = 1;
        let mut offset = 0;
        for found in pattern.find_iter(&text) {
            if remaining == 0 {
                result.truncated = true;
                break;
            }
            remaining -= 1;
            let start = found.start();
            let end = found.end();
            line += text[offset..start].bytes().filter(|&c| c == b'\n').count();
            offset = end;
            let before = text[..start]
                .chars()
                .rev()
                .take(32)
                .take_while(|&c| c != '\n')
                .collect::<Vec<_>>();
            hits.push(Hit {
                line,
                start,
                end,
                before: before.into_iter().rev().collect(),
                matched: found.as_str().to_owned(),
                after: text[end..]
                    .chars()
                    .take(64)
                    .take_while(|&c| c != '\n' && c != '\r')
                    .collect(),
            });
        }
        if !hits.is_empty() {
            let digest = Sha256::digest(text.as_bytes())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            result.files.push(Matches { path, digest, hits });
        }
        if result.truncated {
            break;
        }
    }
    result.files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(result)
}

#[tauri::command]
pub async fn ide_search(root: String, query: String, match_case: bool) -> BridgeResult<Search> {
    tauri::async_runtime::spawn_blocking(move || search(&checkout(&root)?, &query, match_case))
        .await
        .map_err(|_| invalid("Workspace search failed."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_changes_and_search_stay_in_checkout() -> Result<(), Box<dyn std::error::Error>> {
        let root = std::env::temp_dir().join(format!(
            "rr-ide-files-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        fs::create_dir(&root)?;
        let root = root.canonicalize()?;
        for path in [
            "", ".", "..", "../x", "/etc", "C:/x", "x\\y", ".Git", ".runrail", ".env",
        ] {
            assert!(checked(&root, path, true).is_err());
        }
        assert!(change_path(&root, Change::Folder { path: "src".into() }).is_ok());
        assert!(change_path(
            &root,
            Change::File {
                path: "a.txt".into()
            }
        )
        .is_ok());
        fs::write(root.join("a.txt"), "😀\r\nF.O f.o foo")?;
        assert!(change_path(
            &root,
            Change::File {
                path: "a.txt".into()
            }
        )
        .is_err());
        assert!(change_path(
            &root,
            Change::Move {
                path: "a.txt".into(),
                to: "src".into()
            }
        )
        .is_err());
        assert!(change_path(
            &root,
            Change::Move {
                path: "a.txt".into(),
                to: "src/b.txt".into()
            }
        )
        .is_ok());
        assert!(change_path(
            &root,
            Change::Move {
                path: "src".into(),
                to: "src/child".into()
            }
        )
        .is_err());
        fs::create_dir(root.join(".runrail"))?;
        assert!(checkout(&root.join(".runrail").to_string_lossy()).is_err());
        fs::write(root.join(".env"), "f.o")?;
        fs::write(root.join(".gitignore"), "skip.txt\n")?;
        fs::write(root.join("skip.txt"), "f.o")?;
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("src"), root.join("link"))?;
            assert!(checked(&root, "link/x", true).is_err());
        }
        let result = search(&root, "f.o", false).map_err(|_| "search failed")?;
        assert_eq!(result.files.len(), 1);
        let file = &result.files[0];
        assert_eq!(file.path, "src/b.txt");
        assert_eq!(file.hits.len(), 2);
        assert_eq!(file.hits[0].line, 2);
        assert_eq!(file.hits[0].start, 6);
        assert_eq!(file.digest.len(), 64);
        fs::write(root.join("src/b.txt"), "x".repeat(MAX_MATCHES + 1))?;
        let result = search(&root, "x", true).map_err(|_| "search failed")?;
        assert!(result.truncated);
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
