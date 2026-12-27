use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::{Channel, Response};
use wasapi::{
    initialize_mta, AudioClient, DeviceEnumerator, Direction, SampleType, SessionState, StreamMode,
    WaveFormat,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, WAIT_TIMEOUT, HWND, INVALID_HANDLE_VALUE, LPARAM},
    System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    },
    UI::WindowsAndMessaging::{
        EnumChildWindows, EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    },
};

static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
struct ProcInfo {
    ppid: u32,
    exe: String,
}

fn snapshot_processes() -> HashMap<u32, ProcInfo> {
    let mut map = HashMap::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return map;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let end = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let exe = String::from_utf16_lossy(&entry.szExeFile[..end]);
                map.insert(
                    entry.th32ProcessID,
                    ProcInfo {
                        ppid: entry.th32ParentProcessID,
                        exe,
                    },
                );
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }
    map
}

fn descendants_of(root: u32, procs: &HashMap<u32, ProcInfo>) -> HashSet<u32> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&pid, info) in procs {
        children.entry(info.ppid).or_default().push(pid);
    }
    let mut visited = HashSet::new();
    let mut queue = VecDeque::new();
    visited.insert(root);
    queue.push_back(root);
    while let Some(cur) = queue.pop_front() {
        if let Some(kids) = children.get(&cur) {
            for &kid in kids {
                if visited.insert(kid) {
                    queue.push_back(kid);
                }
            }
        }
    }
    visited
}

/// On Windows 11, WASAPI PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE does not
/// match a Chromium/WebView2 AudioService utility process two hops below the Tauri
/// host executable (squadhub.exe -> msedgewebview2.exe browser -> AudioService).
/// Targeting the WebView2 browser process (1 hop above AudioService) excludes all
/// WebView2 playback cleanly and keeps working even if AudioService restarts.
fn self_exclude_target(host_pid: u32, procs: &HashMap<u32, ProcInfo>) -> Option<u32> {
    // Never fall back to the host or a stale audio session. During a browser
    // restart there may briefly be zero or two possible browser processes.
    let mut browsers = procs.iter().filter_map(|(&pid, info)| {
        (info.ppid == host_pid && info.exe.eq_ignore_ascii_case("msedgewebview2.exe"))
            .then_some(pid)
    });
    let pid = browsers.next()?;
    browsers.next().is_none().then_some(pid)
}

struct CaptureTarget(HANDLE);
impl CaptureTarget {
    fn open(pid: u32) -> Option<Self> {
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if handle.is_null() { None } else { Some(Self(handle)) }
    }

    fn alive(&self) -> bool {
        unsafe { WaitForSingleObject(self.0, 0) == WAIT_TIMEOUT }
    }
}
impl Drop for CaptureTarget {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0); }
    }
}

/// Enumerate WASAPI render audio sessions on the default output device.
/// Returns (pid, is_active). Runs on a dedicated MTA thread so it never conflicts
/// with Tauri's STA UI thread.
fn enumerate_render_sessions() -> Vec<(u32, bool)> {
    std::thread::spawn(|| -> Vec<(u32, bool)> {
        let _ = initialize_mta();
        let Ok(enumerator) = DeviceEnumerator::new() else {
            return Vec::new();
        };
        let Ok(device) = enumerator.get_default_device(Direction::Render) else {
            return Vec::new();
        };
        let Ok(manager) = device.get_iaudiosessionmanager() else {
            return Vec::new();
        };
        let Ok(sessions) = manager.get_audiosessionenumerator() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for item in &sessions {
            let Ok(ctrl) = item else { continue };
            let Ok(state) = ctrl.get_state() else { continue };
            if state == SessionState::Expired {
                continue;
            }
            let Ok(pid) = ctrl.get_process_id() else { continue };
            if pid != 0 {
                out.push((pid, state == SessionState::Active));
            }
        }
        out
    })
    .join()
    .unwrap_or_default()
}

/// For multi-process browsers/apps whose WASAPI audio runs in a utility child process
/// (e.g. msedge.exe AudioService -> msedge.exe browser), step up at most 1 hop to a
/// same-exe parent so PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE survives
/// AudioService restarts while staying within Windows's reliable 1-hop matching bound.
fn resolve_session_capture_pid(session_pid: u32, procs: &HashMap<u32, ProcInfo>) -> u32 {
    if let Some(info) = procs.get(&session_pid) {
        if let Some(parent) = procs.get(&info.ppid) {
            if parent.exe.eq_ignore_ascii_case(&info.exe) {
                return info.ppid;
            }
        }
    }
    session_pid
}

/// Some desktop apps render UI in a helper child process while audio belongs to the
/// parent app (for example steamwebhelper.exe -> steam.exe).
fn resolve_window_capture_pid(window_pid: u32, procs: &HashMap<u32, ProcInfo>) -> u32 {
    if let Some(info) = procs.get(&window_pid) {
        if info.exe.eq_ignore_ascii_case("steamwebhelper.exe") {
            let mut cur = info.ppid;
            for _ in 0..3 {
                let Some(p) = procs.get(&cur) else { break };
                if p.exe.eq_ignore_ascii_case("steam.exe") {
                    return cur;
                }
                cur = p.ppid;
            }
        }
    }
    window_pid
}

fn is_ignored_system_window(exe: &str, title: &str) -> bool {
    let low = exe.to_ascii_lowercase();
    if low == "explorer.exe" && title == "Program Manager" {
        return true;
    }
    matches!(
        low.as_str(),
        "textinputhost.exe"
            | "nvidia overlay.exe"
            | "searchhost.exe"
            | "shellexperiencehost.exe"
            | "startmenuexperiencehost.exe"
            | "lockapp.exe"
            | "systemsettings.exe"
            | "widgets.exe"
            | "widgetservice.exe"
            | "applicationframehost.exe"
            | "dwm.exe"
    )
}

fn truncate_label(s: &str, max_chars: usize) -> String {
    let clean = s.trim();
    if clean.chars().count() <= max_chars {
        return clean.to_owned();
    }
    let mut out: String = clean.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn pretty_exe_name(exe: &str) -> &str {
    exe.strip_suffix(".exe")
        .or_else(|| exe.strip_suffix(".EXE"))
        .unwrap_or(exe)
}

fn format_source_label(active: bool, title: Option<&str>, exe: &str) -> String {
    let short_exe = pretty_exe_name(exe);
    let prefix = if active { "[正在出声] " } else { "" };
    match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => {
            let clipped = truncate_label(t, 44);
            if clipped.eq_ignore_ascii_case(short_exe) || short_exe.is_empty() {
                format!("{prefix}{clipped}")
            } else {
                format!("{prefix}{clipped} · {short_exe}")
            }
        }
        None => format!("{prefix}{short_exe}"),
    }
}

fn resolve_uwp_child_pid(hwnd: HWND, host_pid: u32) -> u32 {
    struct State {
        host_pid: u32,
        found: u32,
    }
    unsafe extern "system" fn child_cb(child: HWND, arg: LPARAM) -> i32 {
        let state = &mut *(arg as *mut State);
        let mut cpid = 0u32;
        GetWindowThreadProcessId(child, &mut cpid);
        if cpid != 0 && cpid != state.host_pid {
            state.found = cpid;
            return 0;
        }
        1
    }
    let mut state = State {
        host_pid,
        found: host_pid,
    };
    unsafe {
        EnumChildWindows(hwnd, Some(child_cb), &mut state as *mut _ as LPARAM);
    }
    state.found
}

#[tauri::command]
pub fn audio_windows() -> Vec<(u32, String)> {
    let procs = snapshot_processes();
    let self_tree = descendants_of(std::process::id(), &procs);
    let sessions = enumerate_render_sessions();

    struct WinCollect<'a> {
        procs: &'a HashMap<u32, ProcInfo>,
        self_tree: &'a HashSet<u32>,
        raw: Vec<(u32, String)>,
    }

    unsafe extern "system" fn collect(hwnd: HWND, arg: LPARAM) -> i32 {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if pid == 0 || len <= 0 {
            return 1;
        }
        let ctx = &mut *(arg as *mut WinCollect<'_>);
        if let Some(info) = ctx.procs.get(&pid) {
            if info.exe.eq_ignore_ascii_case("applicationframehost.exe") {
                pid = resolve_uwp_child_pid(hwnd, pid);
            }
        }
        if pid == 0 || ctx.self_tree.contains(&pid) {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..len as usize]);
        let exe = ctx.procs.get(&pid).map(|p| p.exe.as_str()).unwrap_or("");
        if is_ignored_system_window(exe, &title) {
            return 1;
        }
        let resolved = resolve_window_capture_pid(pid, ctx.procs);
        if ctx.self_tree.contains(&resolved) {
            return 1;
        }
        ctx.raw.push((resolved, title));
        1
    }

    let mut ctx = WinCollect {
        procs: &procs,
        self_tree: &self_tree,
        raw: Vec::new(),
    };
    unsafe {
        EnumWindows(Some(collect), &mut ctx as *mut _ as LPARAM);
    }

    // Best visible window title per PID and per executable name (lowercased).
    let mut title_by_pid: HashMap<u32, String> = HashMap::new();
    let mut title_by_exe: HashMap<String, String> = HashMap::new();
    for (pid, title) in &ctx.raw {
        title_by_pid
            .entry(*pid)
            .and_modify(|cur| {
                if title.len() > cur.len() {
                    *cur = title.clone();
                }
            })
            .or_insert_with(|| title.clone());
        if let Some(info) = procs.get(pid) {
            let key = info.exe.to_ascii_lowercase();
            title_by_exe
                .entry(key)
                .and_modify(|cur| {
                    if title.len() > cur.len() {
                        *cur = title.clone();
                    }
                })
                .or_insert_with(|| title.clone());
        }
    }

    // Track per-capture-PID audio state: 2 = active audio session, 1 = inactive session, 0 = window only.
    let mut entries: HashMap<u32, (u8, Option<String>, String)> = HashMap::new();

    for (spid, active) in sessions {
        if self_tree.contains(&spid) {
            continue;
        }
        let cap_pid = resolve_session_capture_pid(spid, &procs);
        if self_tree.contains(&cap_pid) {
            continue;
        }
        let Some(info) = procs.get(&cap_pid).or_else(|| procs.get(&spid)) else {
            continue;
        };
        if is_ignored_system_window(&info.exe, "") {
            continue;
        }
        let rank = if active { 2u8 } else { 1u8 };
        let title = title_by_pid
            .get(&cap_pid)
            .or_else(|| title_by_pid.get(&spid))
            .or_else(|| title_by_exe.get(&info.exe.to_ascii_lowercase()))
            .cloned();
        entries
            .entry(cap_pid)
            .and_modify(|cur| {
                if rank > cur.0 {
                    cur.0 = rank;
                }
                if cur.1.is_none() && title.is_some() {
                    cur.1 = title.clone();
                }
            })
            .or_insert_with(|| (rank, title, info.exe.clone()));
    }

    for (pid, title) in title_by_pid {
        let exe = procs
            .get(&pid)
            .map(|p| p.exe.clone())
            .unwrap_or_default();
        entries.entry(pid).or_insert((0, Some(title), exe));
    }

    let mut ranked: Vec<(u8, u32, String)> = entries
        .into_iter()
        .map(|(pid, (rank, title, exe))| {
            let label = format_source_label(rank == 2, title.as_deref(), &exe);
            (rank, pid, label)
        })
        .collect();

    // Active audio apps first, then recent audio apps, then other windows; alphabetical within rank.
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.to_lowercase().cmp(&b.2.to_lowercase())).then_with(|| a.1.cmp(&b.1)));
    ranked.into_iter().map(|(_, pid, label)| (pid, label)).collect()
}

pub fn stop_all_audio() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

// An IPC response from the previous room can arrive after a new capture starts.
fn stop_generation(current: &AtomicU64, id: u64) {
    let _ = current.compare_exchange(id, id.wrapping_add(1), Ordering::SeqCst, Ordering::SeqCst);
}

#[tauri::command]
pub fn stop_audio(id: u64) {
    stop_generation(&GENERATION, id);
}

fn capture(pid: u32, id: u64, stream: &Channel<Response>) -> Result<(), Box<dyn std::error::Error>> {
    initialize_mta().ok()?;
    let mut retries = 0;
    while GENERATION.load(Ordering::SeqCst) == id {
        let target = if pid == 0 {
            self_exclude_target(std::process::id(), &snapshot_processes())
        } else {
            Some(pid)
        };
        if let Some((target, guard)) = target.and_then(|t| CaptureTarget::open(t).map(|g| (t, g))) {
            if capture_bound(pid, target, &guard, id, stream)? {
                return Ok(());
            }
        }
        // A specific app must be selected again. For system sound discard
        // the old queue and bind to the replacement WebView2 browser only.
        if pid != 0 || retries >= 20 {
            return Err("audio process unavailable".into());
        }
        retries += 1;
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Ok(())
}

fn capture_bound(
    pid: u32,
    target: u32,
    guard: &CaptureTarget,
    id: u64,
    stream: &Channel<Response>,
) -> Result<bool, Box<dyn std::error::Error>> {
    let mut client = AudioClient::new_application_loopback_client(target, pid != 0)?;
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
    client.initialize_client(&format, Direction::Capture, mode, None)?;
    let event = client.set_get_eventhandle()?;
    let source = client.get_audiocaptureclient()?;
    if !guard.alive() { return Ok(false); }
    client.start_stream()?;
    let mut queue = VecDeque::new();
    // A one-byte control message signals successful initialization.
    stream.send(Response::new(vec![1u8]))?;
    const PACKET: usize = 960 * 2 * 4;
    while GENERATION.load(Ordering::SeqCst) == id {
        if !guard.alive() { return Ok(false); }
        if event.wait_for_event(120).is_err() { continue; }
        while source.get_next_packet_size()?.unwrap_or(0) > 0 {
            source.read_from_device_to_deque(&mut queue)?;
            while queue.len() >= PACKET {
                if GENERATION.load(Ordering::SeqCst) != id {
                    client.stop_stream()?;
                    return Ok(true);
                }
                if !guard.alive() { return Ok(false); }
                let bytes: Vec<u8> = queue.drain(..PACKET).collect();
                stream.send(Response::new(bytes))?;
            }
        }
    }
    client.stop_stream()?;
    Ok(true)
}

#[tauri::command]
pub fn start_audio(pid: u32, stream: Channel<Response>) -> Result<u64, String> {
    if pid != 0 {
        let procs = snapshot_processes();
        let self_tree = descendants_of(std::process::id(), &procs);
        if self_tree.contains(&pid) || !procs.contains_key(&pid) {
            return Err("所选应用已退出，请重新选择".to_owned());
        }
    }
    let id = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::Builder::new().name("game-audio".to_owned()).spawn(move || {
        if capture(pid, id, &stream).is_err() && GENERATION.load(Ordering::SeqCst) == id {
            let _ = stream.send(Response::new(vec![0u8]));
        }
    }).map_err(|e| e.to_string())?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_or_duplicate_stop_never_interrupts_new_audio() {
        let current = AtomicU64::new(5);
        stop_generation(&current, 4);
        assert_eq!(current.load(Ordering::SeqCst), 5);
        stop_generation(&current, 5);
        stop_generation(&current, 5);
        assert_eq!(current.load(Ordering::SeqCst), 6);
    }

    fn mk_procs(rows: &[(u32, u32, &str)]) -> HashMap<u32, ProcInfo> {
        rows.iter()
            .map(|&(pid, ppid, exe)| (pid, ProcInfo { ppid, exe: exe.to_owned() }))
            .collect()
    }

    #[test]
    fn self_exclude_targets_webview2_browser_not_host() {
        let procs = mk_procs(&[
            (30920, 1000, "squadhub.exe"),
            (29712, 30920, "msedgewebview2.exe"),
            (20116, 29712, "msedgewebview2.exe"),
            (10920, 29712, "msedgewebview2.exe"),
            (9060, 29328, "msedgewebview2.exe"),
        ]);
        // Without an active session yet, selects our direct WebView2 browser (29712).
        assert_eq!(self_exclude_target(30920, &procs), Some(29712));
        let mut restart = procs.clone();
        restart.remove(&20116);
        assert_eq!(self_exclude_target(30920, &restart), Some(29712));
        restart.insert(42000, procs[&29712].clone());
        assert_eq!(self_exclude_target(30920, &restart), None);
        restart.remove(&29712);
        assert_eq!(self_exclude_target(30920, &restart), Some(42000));
        restart.remove(&42000);
        assert_eq!(self_exclude_target(30920, &restart), None);
        // Descendants include only our tree, not GoogleDriveFS's msedgewebview2 (9060).
        let tree = descendants_of(30920, &procs);
        assert!(tree.contains(&30920));
        assert!(tree.contains(&29712));
        assert!(tree.contains(&20116));
        assert!(!tree.contains(&9060));
    }

    #[test]
    fn resolves_browser_audio_service_and_steam_helper() {
        let procs = mk_procs(&[
            (1812, 500, "steam.exe"),
            (3124, 1812, "steamwebhelper.exe"),
            (13080, 500, "chrome.exe"),
            (18164, 13080, "chrome.exe"),
            (7777, 1812, "Overwatch.exe"),
        ]);
        // Chrome AudioService steps up 1 hop to Chrome browser.
        assert_eq!(resolve_session_capture_pid(18164, &procs), 13080);
        // Overwatch stays on Overwatch.exe (does not climb to steam.exe).
        assert_eq!(resolve_session_capture_pid(7777, &procs), 7777);
        // Steam helper window climbs to steam.exe.
        assert_eq!(resolve_window_capture_pid(3124, &procs), 1812);
    }

    #[test]
    fn formats_labels_and_filters_system_noise() {
        assert!(is_ignored_system_window("explorer.exe", "Program Manager"));
        assert!(!is_ignored_system_window("explorer.exe", "下载"));
        assert!(is_ignored_system_window("NVIDIA Overlay.exe", "NVIDIA GeForce Overlay"));
        assert_eq!(
            format_source_label(true, Some("哔哩哔哩 - Edge"), "msedge.exe"),
            "[正在出声] 哔哩哔哩 - Edge · msedge"
        );
        assert_eq!(format_source_label(false, Some("Steam"), "steam.exe"), "Steam");
        assert_eq!(truncate_label("一二三四五六七八九十", 5), "一二三四…");
    }
}
