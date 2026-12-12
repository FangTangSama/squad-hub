use std::{cell::RefCell, ptr::null_mut};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND},
    System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, EVENT_SYSTEM_FOREGROUND, WINEVENT_OUTOFCONTEXT},
    },
};

struct Watch {
    hook: HWINEVENTHOOK,
    app: AppHandle,
    games: Vec<String>,
    matched: Option<bool>,
}

thread_local! {
    static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
}

fn valid_name(name: &str) -> bool {
    name.len() > 4 && name.len() <= 255 && name.trim() == name
        && name.to_ascii_lowercase().ends_with(".exe")
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        && !name.chars().any(char::is_control)
}

fn matches(path: &str, games: &[String]) -> bool {
    let basename = path.rsplit(['/', '\\']).next().unwrap_or_default();
    games.iter().any(|game| game.eq_ignore_ascii_case(basename))
}

// Only examine the current foreground process after an opt-in event. Never
// retain its path or send window titles or executable names to the webview.
unsafe fn foreground_game(games: &[String]) -> bool {
    let window = GetForegroundWindow();
    if window.is_null() { return false; }
    let mut pid = 0;
    GetWindowThreadProcessId(window, &mut pid);
    if pid == 0 || pid == std::process::id() { return false; }
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if process.is_null() { return false; }
    let mut length = 32768;
    let mut buffer = vec![0u16; length as usize];
    let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length);
    CloseHandle(process);
    ok != 0 && matches(&String::from_utf16_lossy(&buffer[..length as usize]), games)
}

fn update() {
    WATCH.with_borrow_mut(|state| {
        if let Some(watch) = state {
            let matched = unsafe { foreground_game(&watch.games) };
            if watch.matched != Some(matched) {
                watch.matched = Some(matched);
                let _ = watch.app.emit("squad-game", matched);
            }
        }
    });
}

unsafe extern "system" fn changed(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
    update();
}

pub fn stop() {
    if let Some(watch) = WATCH.take() {
        unsafe { UnhookWinEvent(watch.hook); }
    }
}

#[tauri::command(async)]
pub fn watch_games(app: AppHandle, games: Vec<String>) -> Result<(), &'static str> {
    if games.len() > 128 || !games.iter().all(|s| valid_name(s)) {
        return Err("请输入游戏程序文件名，不含路径");
    }
    let target = app.clone();
    let (send, recv) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        stop();
        if !games.is_empty() {
            let hook = unsafe {
                SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND,
                    null_mut(), Some(changed), 0, 0, WINEVENT_OUTOFCONTEXT)
            };
            if hook.is_null() {
                let _ = send.send(Err("无法启用游戏识别"));
                return;
            }
            WATCH.replace(Some(Watch { hook, app: target, games, matched: None }));
            update();
        }
        let _ = send.send(Ok(()));
    }).map_err(|_| "无法设置游戏识别")?;
    recv.recv_timeout(std::time::Duration::from_secs(3)).map_err(|_| "游戏识别响应超时")?
}

#[test]
fn foreground_exact_names() {
    let games = vec!["Game Client.exe".to_string()];
    assert!(valid_name(&games[0]));
    assert!(matches(r"C:\Tests\GAME CLIENT.EXE", &games));
    assert!(!matches(r"C:\Tests\Other Game Client.exe", &games));
    assert!(!matches(r"C:\Game Client.exe\launcher.exe", &games));
    for bad in ["*.exe", ".exe", "c:/foo.exe", "x.exe ", "Game", "x\n.exe"] {
        assert!(!valid_name(bad));
    }
}
