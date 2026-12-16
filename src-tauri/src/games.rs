use crate::game_catalog::{self, Rule};
use std::{cell::RefCell, env, fs, io::Write, path::PathBuf, ptr::null_mut, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};
use tauri::Manager;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY};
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
    excluded: Vec<String>,
    cached: Vec<Rule>,
    matched: Option<bool>,
    title: Option<&'static str>,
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

// Only examine the current foreground process after an opt-in event. Never
// retain its path or send window titles or executable names to the webview.
unsafe fn foreground_game(watch: &Watch) -> (bool, Option<&'static str>) {
    let window = GetForegroundWindow();
    if window.is_null() { return (false,None); }
    let mut pid = 0;
    GetWindowThreadProcessId(window, &mut pid);
    if pid == 0 || pid == std::process::id() { return (false,None); }
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if process.is_null() { return (false,None); }
    let mut length = 32768;
    let mut buffer = vec![0u16; length as usize];
    let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length);
    CloseHandle(process);
    if ok==0{return (false,None);}
    let path=String::from_utf16_lossy(&buffer[..length as usize]);
    let matched=game_catalog::matches(&path,&watch.games,&watch.excluded,&watch.cached);
    let title=if matched {game_catalog::share_title(&path,&watch.cached)}else{None};
    (matched,title)
}

fn update() {
    WATCH.with_borrow_mut(|state| {
        if let Some(watch) = state {
            let (matched,title) = unsafe { foreground_game(watch) };
            if watch.title!=title{
                watch.title=title;
                let _=watch.app.emit("squad-game-title",title);
            }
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
pub fn watch_games(app: AppHandle, games: Vec<String>, excluded: Option<Vec<String>>, enabled: Option<bool>) -> Result<(), &'static str> {
    let excluded=excluded.unwrap_or_default();
    if games.len() > 128 || excluded.len()>128 || !games.iter().chain(excluded.iter()).all(|s| valid_name(s)) {
        return Err("请输入游戏程序文件名，不含路径");
    }
    let enabled=enabled.unwrap_or(!games.is_empty());
    // Startup reads only our previously stored cache, not launcher files.
    let cached = if !enabled{vec![]}else{cache_path(&app).map(|p|game_catalog::load_cache(&p)).unwrap_or_default()};
    let target = app.clone();
    let (send, recv) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        stop();
        if enabled {
            let hook = unsafe {
                SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND,
                    null_mut(), Some(changed), 0, 0, WINEVENT_OUTOFCONTEXT)
            };
            if hook.is_null() {
                let _ = send.send(Err("无法启用游戏识别"));
                return;
            }
            WATCH.replace(Some(Watch { hook, app: target, games, excluded, cached, matched: None, title: None }));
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
    assert!(game_catalog::matches(r"C:\Tests\GAME CLIENT.EXE", &games, &[], &[]));
    assert!(!game_catalog::matches(r"C:\Tests\Other Game Client.exe", &games, &[], &[]));
    assert!(!game_catalog::matches(r"C:\Game Client.exe\launcher.exe", &games, &[], &[]));
    for bad in ["*.exe", ".exe", "c:/foo.exe", "x.exe ", "Game", "x\n.exe"] {
        assert!(!valid_name(bad));
    }
}

fn cache_path(app:&AppHandle)->Option<PathBuf>{
 Some(app.path().app_local_data_dir().ok()?.join("game-catalog.json"))
}
fn registry_root(hive:HKEY,value:&str,view:u32)->Option<PathBuf>{
 let wide=|s:&str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
 let sub=wide(r"Software\Valve\Steam");
 let value=wide(value);
 let mut buf=vec![0u16;32768];
 let mut size=(buf.len()*2) as u32;
 let ok=unsafe{RegGetValueW(hive,sub.as_ptr(),value.as_ptr(),RRF_RT_REG_SZ|view,null_mut(),buf.as_mut_ptr().cast(),&mut size)};
 if ok!=0 || size<2{return None;}
 let len=buf.iter().position(|b|*b==0)?;
 Some(PathBuf::from(String::from_utf16(&buf[..len]).ok()?))
}

// This command is called only by the settings button. It never runs on startup
// or as part of a foreground event; the result contains numbers, not paths.
#[tauri::command(async)]
pub fn scan_installed_games(app:AppHandle)->Result<serde_json::Value,&'static str>{
 static SCAN:Mutex<()>=Mutex::new(());
 let _lock=SCAN.try_lock().map_err(|_|"正在扫描已安装游戏")?;
 let mut steam:Vec<_>=[
  registry_root(HKEY_CURRENT_USER,"SteamPath",0),
  registry_root(HKEY_LOCAL_MACHINE,"InstallPath",RRF_SUBKEY_WOW6432KEY),
  registry_root(HKEY_LOCAL_MACHINE,"InstallPath",0),
 ].into_iter().flatten().collect();
 steam.extend(["ProgramFiles(x86)","ProgramFiles"].into_iter().filter_map(env::var_os).map(|p|PathBuf::from(p).join("Steam")));
 let epic=env::var_os("ProgramData").map(|p|PathBuf::from(p).join("Epic/EpicGamesLauncher/Data/Manifests"));
 let data=game_catalog::scan(&steam,epic.as_deref());
 let path=cache_path(&app).ok_or("无法打开本机应用目录")?;
 let root=path.parent().ok_or("无法打开本机应用目录")?;
 fs::create_dir_all(root).map_err(|_|"无法写入本机游戏缓存")?;
 // Write the cache as one snapshot (a failed refresh keeps the previous copy).
 let nonce=SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_|"本机时间异常")?.as_nanos();
 let temp=path.with_extension(format!("{}-{nonce}.tmp",std::process::id()));
 let bytes=serde_json::to_vec(&game_catalog::cache_json(&data)).map_err(|_|"无法保存本机游戏缓存")?;
 let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&temp)
    .map_err(|_|"无法保存本机游戏缓存")?;
 let saved=file.write_all(&bytes).and_then(|()|file.sync_all());
 drop(file);
 let saved=saved.and_then(|()|fs::rename(&temp,&path));
 if saved.is_err(){
    let _=fs::remove_file(&temp); // only the staging file created above
    return Err("无法保存本机游戏缓存");
 }
 Ok(serde_json::json!({"steam":data.steam,"epic":data.epic,"skipped":data.skipped}))
}
#[tauri::command(async)]
pub fn game_scan_counts(app:AppHandle)->serde_json::Value{
 cache_path(&app).map(|p|game_catalog::counts(&p)).unwrap_or(serde_json::Value::Null)
}
