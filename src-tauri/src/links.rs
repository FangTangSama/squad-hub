use std::ptr::{null, null_mut};
use tauri::Url;
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

fn web_address(raw: &str) -> Result<Url, &'static str> {
    let url = Url::parse(raw).map_err(|_| "链接无效")?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || raw.chars().any(char::is_control)
    {
        return Err("只能打开网页链接");
    }
    Ok(url)
}

#[tauri::command]
pub fn open_chat_link(address: String) -> Result<(), &'static str> {
    let url = web_address(&address)?;
    let wide: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    // Pass one canonical URL to the default browser. Never build a shell command.
    let result = unsafe {
        ShellExecuteW(null_mut(), null(), wide.as_ptr(), null(), null(), SW_SHOWNORMAL)
    };
    if result as isize <= 32 {
        return Err("无法打开默认浏览器，请复制链接");
    }
    Ok(())
}

#[test]
fn chat_link_protocols() {
    assert!(web_address("http://127.0.0.1:17460/").is_ok());
    assert!(web_address("https://example.org/a?b=2&c=3").is_ok());
    for input in ["file:///C:/", "javascript:alert(1)", "https://a@b/", "data:text/html,x", "https://a/\0"] {
        assert!(web_address(input).is_err());
    }
}

// Only reveal a local parent directory. Never execute a received file or a URL.
#[tauri::command(async)]
pub fn open_transfer_folder(path: String) -> Result<(), &'static str> {
    let file = std::path::Path::new(&path);
    let disk = matches!(file.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_)));
    if !disk || !file.is_absolute() || path.chars().any(char::is_control)
        || path[2..].contains(':') || path.contains('"') || !file.is_file() {
        return Err("找不到本地文件");
    }
    let folder = file.parent().filter(|p| p.is_dir()).ok_or("目录不存在")?;
    let explorer = std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("缺少系统目录")?)
        .join("explorer.exe");
    std::process::Command::new(explorer).arg(folder).spawn().map_err(|_| "无法打开所在文件夹")?;
    Ok(())
}

#[test]
fn refuse_nonlocal_transfer_paths() {
    for value in ["relative.txt", r"\\host\share\x", "https://example.com/x", "C:relative", r"C:\a:b"] {
        assert!(open_transfer_folder(value.into()).is_err());
    }
}
