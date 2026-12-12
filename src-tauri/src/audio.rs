use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::{Channel, Response};
use wasapi::{initialize_mta, AudioClient, Direction, SampleType, StreamMode, WaveFormat};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    },
};

static GENERATION: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn audio_windows() -> Vec<(u32, String)> {
    unsafe extern "system" fn collect(hwnd: HWND, arg: LPARAM) -> i32 {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut buf = [0u16; 256];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if pid != 0 && pid != std::process::id() && len > 0 {
            // EnumWindows invokes this callback synchronously on the same thread.
            let list = &mut *(arg as *mut Vec<(u32, String)>);
            list.push((pid, String::from_utf16_lossy(&buf[..len as usize])));
        }
        1
    }
    let mut list: Vec<(u32, String)> = Vec::new();
    unsafe { EnumWindows(Some(collect), &mut list as *mut _ as LPARAM); }
    list.sort();
    list.dedup();
    list
}

#[tauri::command]
pub fn stop_audio() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

fn capture(pid: u32, id: u64, stream: &Channel<Response>) -> Result<(), Box<dyn std::error::Error>> {
    initialize_mta().ok()?;
    // PID zero is our UI sentinel. WASAPI receives the real app PID.
    let target = if pid == 0 { std::process::id() } else { pid };
    let mut client = AudioClient::new_application_loopback_client(target, pid != 0)?;
    let format = WaveFormat::new(32, 32, SampleType::Float, 48000, 2, None);
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
    client.initialize_client(&format, Direction::Capture, mode, None)?;
    let event = client.set_get_eventhandle()?;
    let source = client.get_audiocaptureclient()?;
    client.start_stream()?;
    let mut queue = VecDeque::new();
    // A one-byte control message signals successful initialization.
    stream.send(Response::new(vec![1u8]))?;
    const PACKET: usize = 960 * 2 * 4;
    while GENERATION.load(Ordering::SeqCst) == id {
        if event.wait_for_event(120).is_err() { continue; }
        while source.get_next_packet_size()?.unwrap_or(0) > 0 {
            source.read_from_device_to_deque(&mut queue)?;
            while queue.len() >= PACKET {
                if GENERATION.load(Ordering::SeqCst) != id {
                    client.stop_stream()?;
                    return Ok(());
                }
                let bytes: Vec<u8> = queue.drain(..PACKET).collect();
                stream.send(Response::new(bytes))?;
            }
        }
    }
    client.stop_stream()?;
    Ok(())
}

#[tauri::command]
pub fn start_audio(pid: u32, stream: Channel<Response>) -> Result<(), String> {
    if pid != 0 && !audio_windows().iter().any(|(id, _)| *id == pid) {
        return Err("所选应用已退出，请重新选择".to_owned());
    }
    let id = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::Builder::new().name("game-audio".to_owned()).spawn(move || {
        if capture(pid, id, &stream).is_err() && GENERATION.load(Ordering::SeqCst) == id {
            let _ = stream.send(Response::new(vec![0u8]));
        }
    }).map_err(|e| e.to_string())?;
    Ok(())
}
