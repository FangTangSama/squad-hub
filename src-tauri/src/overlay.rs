use std::{cell::{Cell, RefCell}, mem::size_of, ptr::{null,null_mut}};
use windows_sys::{core::w, Win32::{
 Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
 Graphics::Gdi::*,
 System::LibraryLoader::GetModuleHandleW,
 UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
}};

// Only touched by the app's Windows message thread. No secondary WebView,
// game-process access, global input listener or polling loop.
thread_local! {
    static WINDOW: Cell<HWND> = const { Cell::new(null_mut()) };
    static ROWS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

const STYLES: u32 = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
const CLASS: *const u16 = w!("SquadHubSpeakerOverlay");

unsafe fn scale(hwnd: HWND, value:i32) -> i32 {
    (GetDpiForWindow(hwnd).max(96) as i32 * value + 48) / 96
}

unsafe extern "system" fn proc(hwnd: HWND, msg:u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut bounds = RECT::default();
            GetClientRect(hwnd,&mut bounds);
            let background = CreateSolidBrush(0x00271b18);
            FillRect(dc,&bounds,background);
            DeleteObject(background);
            let font = CreateFontW(
                -scale(hwnd, 15), 0, 0, 0, FW_SEMIBOLD as i32, 0, 0, 0,
                DEFAULT_CHARSET as u32, 0, 0, 0, 0, w!("Microsoft YaHei UI"),
            );
            let original = SelectObject(dc,font);
            SetBkMode(dc,TRANSPARENT as i32);
            let accent = CreateSolidBrush(0x00a4e964);
            let pen = SelectObject(dc,GetStockObject(NULL_PEN));
            let brush = SelectObject(dc,accent);
            SetTextColor(dc,0x00fff7f3);
            ROWS.with_borrow(|rows| {
                for (i,name) in rows.iter().enumerate() {
                    let y=scale(hwnd, 5+32*i as i32);
                    let mut rect = RECT{ left:scale(hwnd,31),top:y,right:bounds.right-scale(hwnd,10),bottom:y+scale(hwnd,32) };
                    Ellipse(dc,scale(hwnd,12),y+scale(hwnd,12),scale(hwnd,21),y+scale(hwnd,21));
                    let row:Vec<_>=name.encode_utf16().collect();
                    DrawTextW(dc,row.as_ptr(),row.len() as i32,&mut rect,DT_VCENTER|DT_SINGLELINE|DT_END_ELLIPSIS|DT_NOPREFIX);
                }
            });
            SelectObject(dc,brush);
            SelectObject(dc,pen);
            SelectObject(dc,original);
            DeleteObject(accent);
            DeleteObject(font);
            EndPaint(hwnd,&ps);
            0
        }
        WM_NCDESTROY => {
            WINDOW.set(null_mut());
            DefWindowProcW(hwnd,msg,wp,lp)
        }
        _ => DefWindowProcW(hwnd,msg,wp,lp)
    }
}

pub fn clear() {
    let hwnd=WINDOW.replace(null_mut());
    if !hwnd.is_null(){ unsafe { DestroyWindow(hwnd); } }
    ROWS.with_borrow_mut(Vec::clear);
}

unsafe fn show(names:Vec<String>) -> Result<(), &'static str> {
    let mut hwnd=WINDOW.get();
    if names.is_empty() {
        if !hwnd.is_null() {ShowWindow(hwnd,SW_HIDE);}
        ROWS.with_borrow_mut(Vec::clear);
        return Ok(())
    }
    let mut monitor=MONITORINFO{cbSize:size_of::<MONITORINFO>() as u32,..Default::default()};
    GetMonitorInfoW(MonitorFromWindow(GetForegroundWindow(),MONITOR_DEFAULTTOPRIMARY),&mut monitor);
    let origin=monitor.rcMonitor;
    if hwnd.is_null() {
        let instance=GetModuleHandleW(null());
        RegisterClassW(&WNDCLASSW{lpfnWndProc:Some(proc),lpszClassName:CLASS,hInstance:instance,..Default::default()});
        hwnd=CreateWindowExW(STYLES,CLASS,w!("SquadHub Speakers"),WS_POPUP,origin.left,origin.top,1,1,null_mut(),null_mut(),instance,null());
        if hwnd.is_null() || SetLayeredWindowAttributes(hwnd,0,227,LWA_ALPHA)==0 {
            if !hwnd.is_null(){DestroyWindow(hwnd);}
            return Err("无法创建说话悬浮窗")
        }
        WINDOW.set(hwnd);
    }
    let height=scale(hwnd,10+32*names.len() as i32);
    ROWS.replace(names);
    if SetWindowPos(hwnd,HWND_TOPMOST,origin.left+scale(hwnd,18),origin.top+scale(hwnd,82),scale(hwnd,206),height,SWP_NOACTIVATE|SWP_SHOWWINDOW)==0 {
        clear();
        return Err("无法显示说话悬浮窗")
    }
    InvalidateRect(hwnd,null(),0);
    Ok(())
}

#[tauri::command(async)]
pub fn speaker_overlay(app:tauri::AppHandle, names:Option<Vec<String>>) -> Result<(), &'static str> {
    if let Some(rows)=&names {
        if rows.len()>32 || rows.iter().any(|s|s.is_empty() || s.len()>128 || s.chars().any(char::is_control)) {
            return Err("说话成员名单无效")
        }
    }
    let (send,recv)=std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let result=match names {
            Some(rows)=>unsafe{show(rows)},
            None=>{clear();Ok(())}
        };
        let _=send.send(result);
    }).map_err(|_|"悬浮窗不可用")?;
    recv.recv_timeout(std::time::Duration::from_secs(2)).map_err(|_|"悬浮窗响应超时")?
}

#[test]
fn native_overlay_window(){
    if std::env::var("SQUAD_OVERLAY_TEST").as_deref()!=Ok("1"){return}
    unsafe {
        let previous = GetForegroundWindow();
        show(vec!["测试队友".into(),"Second".into()]).unwrap();
        let hwnd=WINDOW.get();
        assert!(!hwnd.is_null());
        assert_ne!(IsWindowVisible(hwnd),0);
        assert_eq!(GetWindowLongW(hwnd,GWL_EXSTYLE) as u32 & STYLES,STYLES);
        assert_eq!(GetForegroundWindow(),previous);
        let mut bounds=RECT::default();
        GetWindowRect(hwnd,&mut bounds);
        assert_ne!(WindowFromPoint(windows_sys::Win32::Foundation::POINT{x:bounds.left+12,y:bounds.top+12}),hwnd);
        UpdateWindow(hwnd);
        show(vec![]).unwrap();
        assert_eq!(IsWindowVisible(hwnd),0);
        clear();
        assert_eq!(IsWindow(hwnd),0);
    }
}
