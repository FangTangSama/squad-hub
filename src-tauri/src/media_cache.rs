use std::{
    fs,
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager,
};

const CACHE_DIR_NAME: &str = "media-cache";
const POSTER_DIR_NAME: &str = "_posters";
const MAX_SEGMENT_CHARS: usize = 96;
const MAX_SEGMENT_BYTES: usize = 160;
const MAX_FILE_BYTES: usize = 132 * 1024 * 1024;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn is_windows_reserved(seg: &str) -> bool {
    let stem = seg.split('.').next().unwrap_or(seg);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_segment(seg: &str) -> Result<&str, String> {
    if seg.is_empty() || seg.chars().count() > MAX_SEGMENT_CHARS || seg.len() > MAX_SEGMENT_BYTES {
        return Err("invalid cache path segment length".into());
    }
    if seg == "." || seg == ".." || seg.starts_with('.') || seg.ends_with('.') || seg.starts_with(' ') || seg.ends_with(' ') {
        return Err("invalid cache path segment boundary".into());
    }
    if seg.contains("..") {
        return Err("invalid cache path traversal sequence".into());
    }
    if seg
        .chars()
        .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
    {
        return Err("invalid cache path segment characters".into());
    }
    if is_windows_reserved(seg) {
        return Err("reserved cache path segment".into());
    }
    Ok(seg)
}

pub fn resolve_key(dir: &Path, key: &str) -> Result<PathBuf, String> {
    let parts: Vec<&str> = key.split('/').collect();
    if parts.is_empty() || parts.len() > 2 {
        return Err("cache key must have 1 or 2 segments".into());
    }
    let mut path = dir.to_path_buf();
    for part in parts {
        path.push(sanitize_segment(part)?);
    }
    Ok(path)
}

fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("malformed percent encoding".into());
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| "malformed percent encoding".to_string())?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| "malformed percent encoding".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "invalid utf-8 cache key".into())
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join(CACHE_DIR_NAME))
        .map_err(|e| format!("failed to resolve app local data dir: {e}"))
}

fn is_temp_file_name(name: &str) -> bool {
    name.contains(".tmp.")
}

fn has_in_dir(dir: &Path, key: &str, max_bytes: usize) -> Result<bool, String> {
    let path = resolve_key(dir, key)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) => Ok(meta.file_type().is_file() && meta.len() > 0 && meta.len() <= max_bytes as u64),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("failed to stat cached media: {e}")),
    }
}

fn read_from_dir(dir: &Path, key: &str, max_bytes: usize) -> Result<Option<Vec<u8>>, String> {
    let path = resolve_key(dir, key)?;
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("failed to stat cached media: {e}")),
    };
    if !meta.file_type().is_file() {
        return Err("cached media entry is not a regular file".into());
    }
    if meta.len() > max_bytes as u64 {
        return Err("cached media exceeds size cap".into());
    }
    match fs::read(&path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("failed to read cached media: {e}")),
    }
}

fn write_to_dir(dir: &Path, key: &str, bytes: &[u8], max_bytes: usize) -> Result<(), String> {
    let target_path = resolve_key(dir, key)?;
    if bytes.is_empty() || bytes.len() > max_bytes {
        return Ok(());
    }

    let parent = target_path
        .parent()
        .ok_or_else(|| "invalid cache target parent".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to create media cache dir: {e}"))?;

    let counter = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid cache target filename".to_string())?;
    let tmp_path = parent.join(format!("{file_name}.tmp.{pid}.{counter}"));

    let write_res = (|| -> io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.flush()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to write temporary cache file: {e}"));
    }

    if let Ok(meta) = fs::symlink_metadata(&target_path) {
        if !meta.file_type().is_file() {
            let _ = fs::remove_file(&tmp_path);
            return Err("cache target is not a regular file".into());
        }
        if let Err(e) = fs::remove_file(&target_path) {
            if e.kind() != ErrorKind::NotFound {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("failed to replace existing cache file: {e}"));
            }
        }
    }

    if let Err(e) = fs::rename(&tmp_path, &target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to commit media cache file: {e}"));
    }

    Ok(())
}

fn count_regular_files(dir: &Path) -> (u64, u64) {
    let mut files: u64 = 0;
    let mut bytes: u64 = 0;
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if is_temp_file_name(&name.to_string_lossy()) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if meta.file_type().is_file() {
            files += 1;
            bytes = bytes.saturating_add(meta.len());
        }
    }
    (files, bytes)
}

fn stats_in_dir(dir: &Path) -> Result<serde_json::Value, String> {
    let mut files: u64 = 0;
    let mut bytes: u64 = 0;
    let mut folders: Vec<(String, u64, u64)> = Vec::new();

    match fs::read_dir(dir) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if is_temp_file_name(&name) {
                    continue;
                }
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if meta.file_type().is_file() {
                    files += 1;
                    bytes = bytes.saturating_add(meta.len());
                } else if meta.file_type().is_dir() {
                    let (sub_files, sub_bytes) = count_regular_files(&path);
                    files = files.saturating_add(sub_files);
                    bytes = bytes.saturating_add(sub_bytes);
                    if sub_files > 0 && name != POSTER_DIR_NAME {
                        folders.push((name, sub_files, sub_bytes));
                    }
                }
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(format!("failed to read media cache dir: {e}")),
    }

    folders.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    let folder_json: Vec<serde_json::Value> = folders
        .into_iter()
        .map(|(name, f, b)| serde_json::json!({ "name": name, "files": f, "bytes": b }))
        .collect();

    Ok(serde_json::json!({
        "files": files,
        "bytes": bytes,
        "path": dir.to_string_lossy().into_owned(),
        "folders": folder_json,
    }))
}

fn clear_regular_files(dir: &Path) -> Result<u64, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(format!("failed to read media cache dir: {e}")),
    };
    let mut removed: u64 = 0;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to iterate media cache dir: {e}"))?;
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("failed to stat media cache entry: {e}")),
        };
        if meta.file_type().is_file() {
            match fs::remove_file(&path) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(format!("failed to remove media cache file: {e}")),
            }
        }
    }
    Ok(removed)
}

fn clear_in_dir(dir: &Path) -> Result<u64, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(format!("failed to read media cache dir: {e}")),
    };

    let mut removed: u64 = 0;
    for entry in entries {
        let entry = entry.map_err(|e| format!("failed to iterate media cache dir: {e}"))?;
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("failed to stat media cache entry: {e}")),
        };
        if meta.file_type().is_file() {
            match fs::remove_file(&path) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(format!("failed to remove media cache file: {e}")),
            }
        } else if meta.file_type().is_dir() {
            removed = removed.saturating_add(clear_regular_files(&path)?);
            let _ = fs::remove_dir(&path);
        }
    }

    Ok(removed)
}

#[tauri::command(async)]
pub fn media_cache_has(app: AppHandle, key: String) -> Result<bool, String> {
    let dir = cache_dir(&app)?;
    has_in_dir(&dir, &key, MAX_FILE_BYTES)
}

#[tauri::command(async)]
pub fn media_cache_read(app: AppHandle, key: String) -> Result<Response, String> {
    let dir = cache_dir(&app)?;
    match read_from_dir(&dir, &key, MAX_FILE_BYTES)? {
        Some(bytes) => Ok(Response::new(bytes)),
        None => Ok(Response::new(Vec::new())),
    }
}

#[tauri::command(async)]
pub fn media_cache_write(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let raw_key = request
        .headers()
        .get("x-cache-key")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "missing cache key header".to_string())?;
    let key = percent_decode(raw_key)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw binary cache payload".into());
    };
    let dir = cache_dir(&app)?;
    write_to_dir(&dir, &key, bytes, MAX_FILE_BYTES)
}

#[tauri::command(async)]
pub fn media_cache_stats(app: AppHandle) -> Result<serde_json::Value, String> {
    let dir = cache_dir(&app)?;
    stats_in_dir(&dir)
}

#[tauri::command(async)]
pub fn media_cache_clear(app: AppHandle) -> Result<u64, String> {
    let dir = cache_dir(&app)?;
    clear_in_dir(&dir)
}

#[tauri::command(async)]
pub fn media_cache_open(app: AppHandle, folder: Option<String>) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    let target = match folder.as_deref().map(str::trim) {
        Some(f) if !f.is_empty() => dir.join(sanitize_segment(f)?),
        _ => dir,
    };
    fs::create_dir_all(&target).map_err(|e| format!("failed to create media cache dir: {e}"))?;
    Command::new("explorer")
        .arg(&target)
        .spawn()
        .map_err(|e| format!("failed to open media cache dir: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(label: &str) -> Self {
            let id = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "squadhub-media-cache-test-{label}-{}-{id}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&path);
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn sanitize_and_resolve_keys_including_unicode_folders() {
        let dir = Path::new("cache-root");
        for valid in [
            "img_123-abc.webp",
            "频道 - 综合聊天/42_截图.png",
            "私聊 - Bryan/99_高光时刻.mp4",
            "_posters/hub_general_99.jpg",
        ] {
            assert!(resolve_key(dir, valid).is_ok(), "expected valid: {valid}");
        }

        for invalid in [
            "",
            ".",
            "..",
            ".hidden",
            "../secret",
            "a/../b",
            "a/b/c.png",
            "频道 - 综合聊天/",
            "/abs/file.png",
            r"dir\file.png",
            "CON/file.png",
            "folder/nul.txt",
            "bad:name/a.png",
            "trailing./a.png",
        ] {
            assert!(resolve_key(dir, invalid).is_err(), "expected invalid: {invalid:?}");
        }

        let encoded = "%E9%A2%91%E9%81%93%20-%20%E7%BB%BC%E5%90%88%E8%81%8A%E5%A4%A9/42_%E6%88%AA%E5%9B%BE.png";
        assert_eq!(percent_decode(encoded).unwrap(), "频道 - 综合聊天/42_截图.png");
    }

    #[test]
    fn categorized_folders_write_read_stats_and_clear() {
        let dir = TestDir::new("categorized");
        write_to_dir(dir.path(), "频道 - 综合聊天/10_截图.png", b"12345", MAX_FILE_BYTES).unwrap();
        write_to_dir(dir.path(), "私聊 - Bryan/20_clip.mp4", b"abcdefghij", MAX_FILE_BYTES).unwrap();
        write_to_dir(dir.path(), "_posters/20_poster.jpg", b"pp", MAX_FILE_BYTES).unwrap();

        assert!(has_in_dir(dir.path(), "频道 - 综合聊天/10_截图.png", MAX_FILE_BYTES).unwrap());
        assert_eq!(
            read_from_dir(dir.path(), "私聊 - Bryan/20_clip.mp4", MAX_FILE_BYTES).unwrap(),
            Some(b"abcdefghij".to_vec())
        );

        let stats = stats_in_dir(dir.path()).unwrap();
        assert_eq!(stats["files"], 3);
        assert_eq!(stats["bytes"], 17);
        let folders = stats["folders"].as_array().unwrap();
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0]["name"], "私聊 - Bryan");
        assert_eq!(folders[0]["bytes"], 10);
        assert_eq!(folders[1]["name"], "频道 - 综合聊天");
        assert_eq!(folders[1]["bytes"], 5);

        let removed = clear_in_dir(dir.path()).unwrap();
        assert_eq!(removed, 3);
        let after = stats_in_dir(dir.path()).unwrap();
        assert_eq!(after["files"], 0);
        assert_eq!(after["bytes"], 0);
        assert_eq!(after["folders"].as_array().unwrap().len(), 0);
    }
}
