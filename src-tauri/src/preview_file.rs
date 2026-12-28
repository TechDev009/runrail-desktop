use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::{Mutex, PoisonError};

use tauri::http::{Request, Response};

use crate::error::{BridgeError, BridgeResult};
use crate::workspace;

pub const SCHEME: &str = "runrail-file";
pub const URL: &str = "runrail-file://localhost/preview";
const MIB: usize = 1024 * 1024;
const SNAPSHOT_BUDGET: usize = 64 * MIB;
const TEXT_IMAGE_LIMIT: usize = 10 * MIB;

pub fn is_page(url: &tauri::Url) -> bool {
    let address = url.as_str().split('#').next().unwrap_or_default();
    address == URL || (cfg!(windows) && address == "http://runrail-file.localhost/preview")
}

struct Snapshot {
    label: Option<String>,
    mime: &'static str,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub struct Files(Mutex<HashMap<String, Snapshot>>);

fn invalid() -> BridgeError {
    BridgeError::new(
        "PREVIEW_FILE_INVALID",
        "Choose an existing, readable file to preview.",
    )
}

fn snapshot(
    root: &Path,
    path: &str,
    allow: impl FnOnce(&Path) -> bool,
) -> BridgeResult<Option<Snapshot>> {
    if path.is_empty() || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err(invalid());
    }
    let candidate = match path.strip_prefix("~/") {
        Some(rest) => crate::platform::home_dir().ok_or_else(invalid)?.join(rest),
        None => root.join(path),
    };
    let target = candidate.canonicalize().map_err(|_| invalid())?;
    let name = target.to_str().ok_or_else(invalid)?;
    if name
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
    {
        return Err(invalid());
    }
    let meta = target.metadata().map_err(|_| invalid())?;
    if !meta.is_file() {
        return Err(invalid());
    }
    let html = target
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"));
    let limit = if html { SNAPSHOT_BUDGET } else { TEXT_IMAGE_LIMIT };
    let too_large = || {
        BridgeError::new(
            "PREVIEW_FILE_TOO_LARGE",
            format!("This file exceeds the {} MiB preview limit.", limit / MIB),
        )
    };
    if meta.len() > limit as u64 {
        return Err(too_large());
    }
    if !target.starts_with(root) && !allow(&target) {
        return Ok(None);
    }
    // A link or its parent could have changed while the native prompt was open.
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(&target).map_err(|_| invalid())?;
    let opened = file.metadata().map_err(|_| invalid())?;
    if !opened.is_file() || target.canonicalize().map_err(|_| invalid())? != target {
        return Err(invalid());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (opened.dev(), opened.ino()) != (meta.dev(), meta.ino()) {
            return Err(invalid());
        }
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize + 1);
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| invalid())?;
    if bytes.len() > limit {
        return Err(too_large());
    }
    let mime = if html {
        "text/html; charset=utf-8"
    } else {
        match workspace::image_mime_for_path(&target) {
            Some(mime) => mime,
            None if !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok() => {
                "text/plain; charset=utf-8"
            }
            None => {
                return Err(BridgeError::new(
                    "PREVIEW_FILE_UNSUPPORTED",
                    "Runrail can preview HTML, text and images here.",
                ))
            }
        }
    };
    Ok(Some(Snapshot {
        label: None,
        mime,
        bytes,
    }))
}

impl Files {
    pub fn prepare(
        &self,
        tab: &str,
        workspace: &str,
        path: &str,
        allow: impl FnOnce(&Path) -> bool,
    ) -> BridgeResult<Option<String>> {
        workspace::require_id(tab, "preview tab")?;
        let root = workspace::resolve_workspace(workspace)?;
        let Some(file) = snapshot(&root, path, allow)? else {
            return Ok(None);
        };
        let mut files = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if files.contains_key(tab)
            || files.len() >= 64
            || files.values().map(|f| f.bytes.len()).sum::<usize>() + file.bytes.len()
                > SNAPSHOT_BUDGET
        {
            return Err(BridgeError::new(
                "PREVIEW_FILE_LIMIT",
                "Close a file preview and try again.",
            ));
        }
        files.insert(tab.to_owned(), file);
        Ok(Some(URL.into()))
    }

    pub fn contains(&self, tab: &str) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(tab)
    }

    pub fn bind(&self, tab: &str, label: &str) -> BridgeResult<()> {
        let mut files = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        files.get_mut(tab).ok_or_else(invalid)?.label = Some(label.to_owned());
        Ok(())
    }

    pub fn close(&self, tab: &str) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(tab);
    }

    pub fn retain(&self, tabs: &[String]) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|tab, _| tabs.contains(tab));
    }

    pub fn respond(&self, label: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let files = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let file = files
            .values()
            .find(|file| file.label.as_deref() == Some(label));
        let (status, mime, bytes) = match file {
            Some(file) if request.method() == "GET" && request.uri().path() == "/preview" => {
                (200, file.mime, file.bytes.clone())
            }
            _ => (404, "text/plain", Vec::new()),
        };
        Response::builder()
            .status(status)
            .header("Content-Type", mime)
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
            .body(bytes)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn large_html_previews_keep_other_file_limits_and_require_outside_approval() {
        let dir = std::env::temp_dir().join(format!("runrail-large-html-{}", std::process::id()));
        fs::create_dir_all(dir.join("project")).unwrap();
        let root = dir.join("project").canonicalize().unwrap();
        let page = dir.join("game.HTML");
        let file = File::create(&page).unwrap();
        file.set_len(18 * 1024 * 1024).unwrap();
        let path = "../game.HTML";
        assert!(snapshot(&root, path, |_| false).unwrap().is_none());
        let html = snapshot(&root, path, |_| true).unwrap().unwrap();
        assert_eq!(html.mime, "text/html; charset=utf-8");
        assert_eq!(html.bytes.len(), 18 * 1024 * 1024);

        for (name, limit) in [("index.htm", 64), ("data.txt", 10), ("image.png", 10)] {
            File::create(root.join(name)).unwrap().set_len(limit * 1024 * 1024 + 1).unwrap();
            assert!(matches!(snapshot(&root, name, |_| true), Err(e) if e.code == "PREVIEW_FILE_TOO_LARGE"));
        }
        drop(file);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_the_chosen_file_is_served_to_the_owning_webview() {
        let dir = std::env::temp_dir().join(format!("runrail-preview-file-{}", std::process::id()));
        fs::create_dir_all(dir.join("project")).unwrap();
        let root = dir.join("project").canonicalize().unwrap();
        let target = dir.join("my design.HTML");
        fs::write(&target, "<h1>Outside</h1>").unwrap();
        fs::write(root.join("index.htm"), "<h1>Inside</h1>").unwrap();
        let inside = snapshot(&root, "index.htm", |_| panic!("inside"))
            .unwrap()
            .unwrap();
        assert_eq!(inside.mime, "text/html; charset=utf-8");
        let path = "../my design.HTML";
        assert!(snapshot(&root, path, |p| {
            assert_eq!(p, target.canonicalize().unwrap());
            false
        })
        .unwrap()
        .is_none());
        #[cfg(unix)]
        {
            let link = root.join("symlink.html");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            assert!(snapshot(&root, "symlink.html", |_| false)
                .unwrap()
                .is_none());
        }
        let outside = snapshot(&root, path, |_| true).unwrap().unwrap();
        fs::write(&target, "changed").unwrap();
        let files = Files::default();
        files.0.lock().unwrap().insert("tab".into(), outside);
        files.bind("tab", "preview-1").unwrap();
        let get = |label, path| files.respond(label, &Request::get(path).body(Vec::new()).unwrap());
        assert_eq!(get("preview-1", URL).body(), b"<h1>Outside</h1>");
        assert_eq!(get("preview-2", URL).status(), 404);
        assert_eq!(get("main", URL).status(), 404);
        assert_eq!(get("preview-1", "/other.html").status(), 404);
        files.close("tab");
        assert_eq!(get("preview-1", URL).status(), 404);
        assert!(snapshot(&root, "index.htm\0", |_| true).is_err());
        assert!(snapshot(&root, ".", |_| true).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
