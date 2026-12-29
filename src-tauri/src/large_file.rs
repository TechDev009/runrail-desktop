use crate::{
    error::{BridgeError, BridgeResult},
    ide_files::{checked, checkout},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, Metadata, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};
use tempfile::NamedTempFile;

const PAGE: u64 = 128 * 1024;
const SMALL_FILE: u64 = 256 * 1024;

#[derive(Serialize)]
pub struct FilePage {
    index: u64,
    count: u64,
    start: u64,
    end: u64,
    bytes: u64,
    revision: String,
    text: String,
}

fn fail(message: &str) -> BridgeError {
    BridgeError::new("IDE_FILE_PAGE", message)
}

fn io_error(error: io::Error) -> BridgeError {
    fail(&error.to_string())
}

fn conflict() -> BridgeError {
    BridgeError::new(
        "IDE_FILE_CHANGED",
        "The file changed on disk. Reload before saving.",
    )
}

fn open(path: &Path, writing: bool) -> BridgeResult<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(writing);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(io_error)?;
    let meta = file.metadata().map_err(io_error)?;
    if !meta.is_file() {
        return Err(fail("Choose a regular file."));
    }
    #[cfg(unix)]
    if writing {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 || meta.mode() & 0o6000 != 0 {
            return Err(fail("Cannot replace linked or privileged files."));
        }
    }
    Ok(file)
}

fn stamp(meta: &Metadata) -> BridgeResult<String> {
    let mut value = format!("{}.{:?}", meta.len(), meta.modified().map_err(io_error)?);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        value.push_str(&format!(
            ".{}.{}.{}.{}",
            meta.dev(),
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec()
        ));
    }
    Ok(value)
}

// Both neighbors compute the same cut, including when a character or CRLF crosses it.
fn boundary(file: &mut File, at: u64, size: u64) -> io::Result<u64> {
    if at == 0 || at >= size {
        return Ok(at.min(size));
    }
    file.seek(SeekFrom::Start(at - 3))?;
    let mut bytes = [0; 4];
    file.read_exact(&mut bytes)?;
    let mut i = 3;
    if bytes[2..] == *b"\r\n" {
        i -= 1;
    } else {
        while i > 0 && bytes[i] & 0xc0 == 0x80 {
            i -= 1;
        }
    }
    Ok(at - (3 - i) as u64)
}

fn read_page(file: &mut File, index: u64) -> BridgeResult<FilePage> {
    let meta = file.metadata().map_err(io_error)?;
    let bytes = meta.len();
    let count = bytes.div_ceil(PAGE).max(1);
    let index = index.min(count - 1);
    let start = boundary(file, index * PAGE, bytes).map_err(io_error)?;
    let end = boundary(file, (index + 1) * PAGE, bytes).map_err(io_error)?;
    file.seek(SeekFrom::Start(start)).map_err(io_error)?;
    let mut data = vec![0; (end - start) as usize];
    file.read_exact(&mut data).map_err(io_error)?;
    let text = String::from_utf8(data)
        .ok()
        .filter(|s| !s.contains('\0'))
        .ok_or_else(|| fail("This page contains binary data or invalid UTF-8."))?;
    let before = stamp(&meta)?;
    if before != stamp(&file.metadata().map_err(io_error)?)? {
        return Err(conflict());
    }
    let digest = Sha256::digest(text.as_bytes());
    let revision = format!("{before}:{digest:?}");
    Ok(FilePage {
        index,
        count,
        start,
        end,
        bytes,
        revision,
        text,
    })
}

fn save(path: &Path, index: u64, revision: &str, text: &str) -> BridgeResult<FilePage> {
    if text.len() > 512 * 1024 || text.contains('\0') {
        return Err(fail(
            "Each edited page must be at most 512 KiB of UTF-8 text.",
        ));
    }
    let mut source = open(path, true)?;
    let meta = source.metadata().map_err(io_error)?;
    let page = read_page(&mut source, index)?;
    if page.index != index || page.revision != revision {
        return Err(conflict());
    }
    let parent = path
        .parent()
        .ok_or_else(|| fail("Missing parent folder."))?;
    let mut temp = NamedTempFile::new_in(parent).map_err(io_error)?;
    source.rewind().map_err(io_error)?;
    if io::copy(&mut (&mut source).take(page.start), temp.as_file_mut()).map_err(io_error)?
        != page.start
    {
        return Err(conflict());
    }
    temp.write_all(text.as_bytes()).map_err(io_error)?;
    source.seek(SeekFrom::Start(page.end)).map_err(io_error)?;
    if io::copy(&mut source, temp.as_file_mut()).map_err(io_error)? != page.bytes - page.end {
        return Err(conflict());
    }
    temp.as_file()
        .set_permissions(meta.permissions())
        .map_err(io_error)?;
    temp.as_file().sync_all().map_err(io_error)?;
    if stamp(&meta)? != stamp(&path.symlink_metadata().map_err(io_error)?)? {
        return Err(conflict());
    }
    drop(source);
    let mut saved = temp.persist(path).map_err(|e| io_error(e.error))?;
    read_page(&mut saved, index)
}

#[tauri::command]
pub async fn ide_file_page(
    root: String,
    path: String,
    index: Option<u64>,
) -> BridgeResult<Option<FilePage>> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = checkout(&root)?;
        let path = checked(&root, &path, false)?;
        let mut file = open(&path, false)?;
        if index.is_none() && file.metadata().map_err(io_error)?.len() <= SMALL_FILE {
            return Ok(None);
        }
        read_page(&mut file, index.unwrap_or(0)).map(Some)
    })
    .await
    .map_err(|_| fail("Could not open this page."))?
}

#[tauri::command]
pub async fn ide_save_page(
    root: String,
    path: String,
    index: u64,
    revision: String,
    text: String,
) -> BridgeResult<FilePage> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = checkout(&root)?;
        save(&checked(&root, &path, false)?, index, &revision, &text)
    })
    .await
    .map_err(|_| fail("Could not save this page."))?
}

#[derive(Serialize)]
pub struct Found {
    page: FilePage,
    offset: u64,
    next: u64,
}

fn find(file: &mut File, query: &str, from: u64) -> BridgeResult<Option<Found>> {
    if query.is_empty() || query.len() > 1024 || query.contains(['\0', '\n', '\r']) {
        return Err(fail("Enter a single line of text to find."));
    }
    let meta = file.metadata().map_err(io_error)?;
    let finder = memchr::memmem::Finder::new(query.as_bytes());
    let mut window = vec![0; 1024 * 1024];
    let mut pos = from;
    while pos < meta.len() {
        file.seek(SeekFrom::Start(pos)).map_err(io_error)?;
        let n = (meta.len() - pos).min(window.len() as u64) as usize;
        file.read_exact(&mut window[..n]).map_err(io_error)?;
        if let Some(hit) = finder.find(&window[..n]) {
            let offset = pos + hit as u64;
            let mut index = offset / PAGE;
            if offset >= boundary(file, (index + 1) * PAGE, meta.len()).map_err(io_error)? {
                index += 1;
            }
            let page = read_page(file, index)?;
            if stamp(&meta)? != stamp(&file.metadata().map_err(io_error)?)? {
                return Err(conflict());
            }
            return Ok(Some(Found {
                page,
                offset,
                next: offset + query.len() as u64,
            }));
        }
        if pos + n as u64 >= meta.len() {
            break;
        }
        // Retain the possible prefix of a match spanning the next read.
        pos += (n - query.len() + 1) as u64;
    }
    Ok(None)
}

#[tauri::command]
pub async fn ide_find_page(
    root: String,
    path: String,
    query: String,
    from: u64,
) -> BridgeResult<Option<Found>> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = checkout(&root)?;
        let mut file = open(&checked(&root, &path, false)?, false)?;
        find(&mut file, &query, from)
    })
    .await
    .map_err(|_| fail("Could not search this file."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_across_windows() -> Result<(), Box<dyn std::error::Error>> {
        let mut file = tempfile::tempfile()?;
        file.write_all(&vec![b'a'; 1024 * 1024 - 1])?;
        file.write_all("😃next next".as_bytes())?;
        let hit = find(&mut file, "😃next", 0)
            .map_err(|_| "search")?
            .ok_or("missing match")?;
        assert_eq!(hit.page.index, 8);
        assert_eq!(hit.offset, hit.page.start);
        let second = find(&mut file, "next", hit.next)
            .map_err(|_| "search")?
            .ok_or("missing next")?;
        assert_eq!(second.offset, hit.next + 1);
        assert!(find(&mut file, "next", second.next)
            .map_err(|_| "search")?
            .is_none());
        Ok(())
    }

    #[test]
    fn page_edges_and_conflicts() -> Result<(), Box<dyn std::error::Error>> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("text");
        let text = format!(
            "{}😃{}\r\nend",
            "a".repeat(PAGE as usize - 1),
            "b".repeat(PAGE as usize - 4)
        );
        std::fs::write(&path, &text)?;
        let mut file = File::open(&path)?;
        let mut chunks = Vec::new();
        for i in 0..3 {
            chunks.push(read_page(&mut file, i).map_err(|_| "page")?);
        }
        assert_eq!(chunks[0].end, PAGE - 1);
        assert_eq!(chunks[2].text, "\r\nend");
        assert_eq!(
            chunks.iter().map(|p| p.text.as_str()).collect::<String>(),
            text
        );
        drop(file);
        let saved = save(&path, 1, &chunks[1].revision, "short")
            .map_err(|e| format!("save: {}", e.message))?;
        assert_eq!(saved.count, 2);
        assert_eq!(
            std::fs::read_to_string(&path)?,
            format!("{}short\r\nend", chunks[0].text)
        );
        assert!(save(&path, 1, &chunks[1].revision, "stale").is_err());
        std::fs::write(&path, "external")?;
        assert!(save(&path, 1, &saved.revision, "overwrite").is_err());
        assert_eq!(std::fs::read_to_string(path)?, "external");
        Ok(())
    }
}
