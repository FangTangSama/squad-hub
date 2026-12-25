use std::{
    cell::{Cell, RefCell},
    mem::size_of,
    ptr::{null, null_mut},
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
    },
};

// Only touched by the app's Windows message thread. No secondary WebView,
// game-process access, global input listener or polling loop.
thread_local! {
    static WINDOW: Cell<HWND> = const { Cell::new(null_mut()) };
    static STATE: RefCell<OverlayState> = RefCell::new(OverlayState::default());
}

const STYLES: u32 =
    WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
const CLASS: *const u16 = w!("SquadHubSpeakerOverlay");

const DEFAULT_OPACITY: u8 = 227;
const MIN_OPACITY: u8 = 110;
const DEFAULT_BG: u32 = 0x0027_1b18;
const DEFAULT_BORDER: u32 = 0x0046_3732;
const DEFAULT_ACCENT: u32 = 0x00a4_e964;
const DEFAULT_INK: u32 = 0x00ff_f7f3;
const DEFAULT_MUTED: u32 = 0x00a6_9d99;
const STATUS_MUTED_COLOR: u32 = 0x0052_52eb;
const STATUS_DEAF_COLOR: u32 = 0x0044_44ef;

const CARD_WIDTH: i32 = 206;
const CARD_PAD_Y: i32 = 5;
const CARD_RADIUS: i32 = 10;
const SELF_ROW_HEIGHT: i32 = 28;
const DIVIDER_GAP: i32 = 7;
const SPEAKER_ROW_HEIGHT: i32 = 32;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OverlayStyle {
    pub corner: Option<String>,      // "top-left" | "top-right" | "bottom-left" | "bottom-right"
    pub opacity: Option<u8>,         // clamped to 110..=255, default 227
    pub bg: Option<u32>,             // Win32 COLORREF 0x00BBGGRR, default 0x00271b18
    pub border: Option<u32>,         // Win32 COLORREF 0x00BBGGRR, default 0x00463732
    pub accent: Option<u32>,         // Win32 COLORREF 0x00BBGGRR, default 0x00a4e964
    pub ink: Option<u32>,            // Win32 COLORREF 0x00BBGGRR, default 0x00fff7f3
    pub muted: Option<u32>,          // Win32 COLORREF 0x00BBGGRR, default 0x00a69d99
    pub self_status: Option<String>, // None | Some("mic") | Some("muted") | Some("deaf")
}

impl OverlayStyle {
    pub fn from_json(value: &serde_json::Value) -> Self {
        let Some(obj) = value.as_object() else {
            return Self::default();
        };
        let get_str = |key: &str| obj.get(key).and_then(|v| v.as_str()).map(str::to_owned);
        let get_u32 = |key: &str| obj.get(key).and_then(|v| v.as_u64()).map(|n| n as u32);
        let opacity = obj.get("opacity").and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_i64().map(|n| n.max(0) as u64))
                .or_else(|| v.as_f64().map(|n| n.round().clamp(0.0, 255.0) as u64))
        }).map(|n| n.min(255) as u8);
        Self {
            corner: get_str("corner"),
            opacity,
            bg: get_u32("bg"),
            border: get_u32("border"),
            accent: get_u32("accent"),
            ink: get_u32("ink"),
            muted: get_u32("muted"),
            self_status: get_str("selfStatus").or_else(|| get_str("self_status")),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Corner {
    #[default]
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SelfStatus {
    Mic,
    Muted,
    Deaf,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ResolvedStyle {
    corner: Corner,
    opacity: u8,
    bg: u32,
    border: u32,
    accent: u32,
    ink: u32,
    muted: u32,
    self_status: Option<SelfStatus>,
}

impl Default for ResolvedStyle {
    fn default() -> Self {
        Self {
            corner: Corner::TopLeft,
            opacity: DEFAULT_OPACITY,
            bg: DEFAULT_BG,
            border: DEFAULT_BORDER,
            accent: DEFAULT_ACCENT,
            ink: DEFAULT_INK,
            muted: DEFAULT_MUTED,
            self_status: None,
        }
    }
}

#[derive(Clone, Debug, Default)]
struct OverlayState {
    rows: Vec<String>,
    style: ResolvedStyle,
}

fn mask_colorref(color: u32) -> u32 {
    color & 0x00ff_ffff
}

fn clamp_opacity(opacity: Option<u8>) -> u8 {
    opacity.unwrap_or(DEFAULT_OPACITY).clamp(MIN_OPACITY, 255)
}

fn parse_corner(raw: Option<&str>) -> Corner {
    match raw.map(str::trim) {
        Some(s) if s.eq_ignore_ascii_case("top-right") => Corner::TopRight,
        Some(s) if s.eq_ignore_ascii_case("bottom-left") => Corner::BottomLeft,
        Some(s) if s.eq_ignore_ascii_case("bottom-right") => Corner::BottomRight,
        _ => Corner::TopLeft,
    }
}

fn parse_self_status(raw: Option<&str>) -> Option<SelfStatus> {
    match raw.map(str::trim) {
        Some(s) if s.eq_ignore_ascii_case("mic") => Some(SelfStatus::Mic),
        Some(s) if s.eq_ignore_ascii_case("muted") => Some(SelfStatus::Muted),
        Some(s) if s.eq_ignore_ascii_case("deaf") => Some(SelfStatus::Deaf),
        _ => None,
    }
}

impl ResolvedStyle {
    fn from_option(style: Option<OverlayStyle>) -> Self {
        let Some(s) = style else {
            return Self::default();
        };
        Self {
            corner: parse_corner(s.corner.as_deref()),
            opacity: clamp_opacity(s.opacity),
            bg: mask_colorref(s.bg.unwrap_or(DEFAULT_BG)),
            border: mask_colorref(s.border.unwrap_or(DEFAULT_BORDER)),
            accent: mask_colorref(s.accent.unwrap_or(DEFAULT_ACCENT)),
            ink: mask_colorref(s.ink.unwrap_or(DEFAULT_INK)),
            muted: mask_colorref(s.muted.unwrap_or(DEFAULT_MUTED)),
            self_status: parse_self_status(s.self_status.as_deref()),
        }
    }

    fn self_status_visual(self) -> Option<(u32, u32, &'static str)> {
        match self.self_status? {
            SelfStatus::Mic => Some((self.accent, self.ink, "开麦")),
            SelfStatus::Muted => Some((STATUS_MUTED_COLOR, self.muted, "已闭麦")),
            SelfStatus::Deaf => Some((STATUS_DEAF_COLOR, self.muted, "已关耳机")),
        }
    }
}

fn scale_for_dpi(dpi: u32, value: i32) -> i32 {
    (dpi.max(96) as i32 * value + 48) / 96
}

unsafe fn scale(hwnd: HWND, value: i32) -> i32 {
    scale_for_dpi(GetDpiForWindow(hwnd), value)
}

fn compute_content_height_unscaled(has_self_status: bool, speaker_count: usize) -> i32 {
    let speakers = speaker_count as i32;
    match (has_self_status, speakers) {
        (false, 0) => 0,
        (false, n) => CARD_PAD_Y * 2 + SPEAKER_ROW_HEIGHT * n,
        (true, 0) => CARD_PAD_Y * 2 + SELF_ROW_HEIGHT,
        (true, n) => CARD_PAD_Y * 2 + SELF_ROW_HEIGHT + DIVIDER_GAP + SPEAKER_ROW_HEIGHT * n,
    }
}

fn compute_window_pos(
    monitor: RECT,
    work: RECT,
    width: i32,
    height: i32,
    corner: Corner,
    dpi: u32,
) -> (i32, i32) {
    let margin_x = scale_for_dpi(dpi, 18);
    let margin_top = scale_for_dpi(dpi, 82);
    let margin_bottom = scale_for_dpi(dpi, 24);
    match corner {
        Corner::TopLeft => (monitor.left + margin_x, monitor.top + margin_top),
        Corner::TopRight => (monitor.right - width - margin_x, monitor.top + margin_top),
        Corner::BottomLeft => (work.left + margin_x, work.bottom - height - margin_bottom),
        Corner::BottomRight => (
            work.right - width - margin_x,
            work.bottom - height - margin_bottom,
        ),
    }
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut ps);
            let mut bounds = RECT::default();
            GetClientRect(hwnd, &mut bounds);

            STATE.with_borrow(|state| {
                let style = state.style;
                let diameter = scale(hwnd, CARD_RADIUS) * 2;

                let bg_brush = CreateSolidBrush(style.bg);
                let border_pen = CreatePen(PS_SOLID as i32, 1, style.border);
                let orig_brush = SelectObject(dc, bg_brush);
                let orig_pen = SelectObject(dc, border_pen);
                RoundRect(
                    dc,
                    0,
                    0,
                    bounds.right,
                    bounds.bottom,
                    diameter,
                    diameter,
                );

                SetBkMode(dc, TRANSPARENT as i32);

                let mut y_unscaled = CARD_PAD_Y;

                if let Some((dot_color, text_color, label)) = style.self_status_visual() {
                    let y = scale(hwnd, y_unscaled);
                    let row_h = scale(hwnd, SELF_ROW_HEIGHT);
                    let status_font = CreateFontW(
                        -scale(hwnd, 13),
                        0,
                        0,
                        0,
                        FW_SEMIBOLD as i32,
                        0,
                        0,
                        0,
                        DEFAULT_CHARSET as u32,
                        0,
                        0,
                        0,
                        0,
                        w!("Microsoft YaHei UI"),
                    );
                    let status_brush = CreateSolidBrush(dot_color);
                    let prev_font = SelectObject(dc, status_font);
                    SelectObject(dc, GetStockObject(NULL_PEN));
                    SelectObject(dc, status_brush);

                    let dot_top = y + scale(hwnd, 10);
                    let dot_bottom = y + scale(hwnd, 19);
                    Ellipse(dc, scale(hwnd, 12), dot_top, scale(hwnd, 21), dot_bottom);

                    SetTextColor(dc, text_color);
                    let mut rect = RECT {
                        left: scale(hwnd, 31),
                        top: y,
                        right: bounds.right - scale(hwnd, 10),
                        bottom: y + row_h,
                    };
                    let text: Vec<u16> = label.encode_utf16().collect();
                    DrawTextW(
                        dc,
                        text.as_ptr(),
                        text.len() as i32,
                        &mut rect,
                        DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                    );

                    SelectObject(dc, prev_font);
                    SelectObject(dc, orig_brush);
                    DeleteObject(status_brush);
                    DeleteObject(status_font);

                    y_unscaled += SELF_ROW_HEIGHT;

                    if !state.rows.is_empty() {
                        let sep_y = scale(hwnd, y_unscaled + DIVIDER_GAP / 2);
                        SelectObject(dc, border_pen);
                        MoveToEx(dc, scale(hwnd, 12), sep_y, null_mut());
                        LineTo(dc, bounds.right - scale(hwnd, 12), sep_y);
                        y_unscaled += DIVIDER_GAP;
                    }
                }

                if !state.rows.is_empty() {
                    let font = CreateFontW(
                        -scale(hwnd, 15),
                        0,
                        0,
                        0,
                        FW_SEMIBOLD as i32,
                        0,
                        0,
                        0,
                        DEFAULT_CHARSET as u32,
                        0,
                        0,
                        0,
                        0,
                        w!("Microsoft YaHei UI"),
                    );
                    let accent_brush = CreateSolidBrush(style.accent);
                    let prev_font = SelectObject(dc, font);
                    SelectObject(dc, GetStockObject(NULL_PEN));
                    SelectObject(dc, accent_brush);
                    SetTextColor(dc, style.ink);

                    for (i, name) in state.rows.iter().enumerate() {
                        let y = scale(hwnd, y_unscaled + SPEAKER_ROW_HEIGHT * i as i32);
                        let mut rect = RECT {
                            left: scale(hwnd, 31),
                            top: y,
                            right: bounds.right - scale(hwnd, 10),
                            bottom: y + scale(hwnd, SPEAKER_ROW_HEIGHT),
                        };
                        Ellipse(
                            dc,
                            scale(hwnd, 12),
                            y + scale(hwnd, 12),
                            scale(hwnd, 21),
                            y + scale(hwnd, 21),
                        );
                        let row: Vec<u16> = name.encode_utf16().collect();
                        DrawTextW(
                            dc,
                            row.as_ptr(),
                            row.len() as i32,
                            &mut rect,
                            DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                        );
                    }

                    SelectObject(dc, prev_font);
                    SelectObject(dc, orig_brush);
                    DeleteObject(accent_brush);
                    DeleteObject(font);
                }

                SelectObject(dc, orig_brush);
                SelectObject(dc, orig_pen);
                DeleteObject(border_pen);
                DeleteObject(bg_brush);
            });

            EndPaint(hwnd, &mut ps);
            0
        }
        WM_NCDESTROY => {
            WINDOW.set(null_mut());
            DefWindowProcW(hwnd, msg, wp, lp)
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

pub fn clear() {
    let hwnd = WINDOW.replace(null_mut());
    if !hwnd.is_null() {
        unsafe {
            DestroyWindow(hwnd);
        }
    }
    STATE.with_borrow_mut(|state| {
        state.rows.clear();
        state.style = ResolvedStyle::default();
    });
}

unsafe fn show(names: Vec<String>, style: ResolvedStyle) -> Result<(), &'static str> {
    let mut hwnd = WINDOW.get();
    if names.is_empty() && style.self_status.is_none() {
        if !hwnd.is_null() {
            ShowWindow(hwnd, SW_HIDE);
        }
        STATE.with_borrow_mut(|state| {
            state.rows.clear();
            state.style = style;
        });
        return Ok(());
    }

    let mut monitor = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    GetMonitorInfoW(
        MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY),
        &mut monitor,
    );
    let origin = monitor.rcMonitor;

    if hwnd.is_null() {
        let instance = GetModuleHandleW(null());
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(proc),
            lpszClassName: CLASS,
            hInstance: instance,
            ..Default::default()
        });
        hwnd = CreateWindowExW(
            STYLES,
            CLASS,
            w!("SquadHub Speakers"),
            WS_POPUP,
            origin.left,
            origin.top,
            1,
            1,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );
        if hwnd.is_null() {
            return Err("无法创建说话悬浮窗");
        }
        WINDOW.set(hwnd);
    }

    if SetLayeredWindowAttributes(hwnd, 0, style.opacity, LWA_ALPHA) == 0 {
        clear();
        return Err("无法创建说话悬浮窗");
    }

    let dpi = GetDpiForWindow(hwnd).max(96);
    let width = scale_for_dpi(dpi, CARD_WIDTH);
    let height_unscaled = compute_content_height_unscaled(style.self_status.is_some(), names.len());
    let height = scale_for_dpi(dpi, height_unscaled);
    let (x, y) = compute_window_pos(origin, monitor.rcWork, width, height, style.corner, dpi);

    STATE.replace(OverlayState { rows: names, style });

    let diameter = scale_for_dpi(dpi, CARD_RADIUS) * 2;
    let rgn = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
    if !rgn.is_null() && SetWindowRgn(hwnd, rgn, 1) == 0 {
        DeleteObject(rgn);
    }

    if SetWindowPos(
        hwnd,
        HWND_TOPMOST,
        x,
        y,
        width,
        height,
        SWP_NOACTIVATE | SWP_SHOWWINDOW,
    ) == 0
    {
        clear();
        return Err("无法显示说话悬浮窗");
    }

    InvalidateRect(hwnd, null(), 0);
    Ok(())
}

#[tauri::command(async)]
pub fn speaker_overlay(
    app: tauri::AppHandle,
    names: Option<Vec<String>>,
    style: Option<serde_json::Value>,
) -> Result<(), &'static str> {
    if let Some(rows) = &names {
        if rows.len() > 32
            || rows
                .iter()
                .any(|s| s.is_empty() || s.len() > 128 || s.chars().any(char::is_control))
        {
            return Err("说话成员名单无效");
        }
    }
    let parsed_style = style.as_ref().map(OverlayStyle::from_json);
    let resolved = ResolvedStyle::from_option(parsed_style);
    let (send, recv) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let result = match (names, resolved.self_status) {
            (None, None) => {
                clear();
                Ok(())
            }
            (Some(rows), _) => unsafe { show(rows, resolved) },
            (None, Some(_)) => unsafe { show(Vec::new(), resolved) },
        };
        let _ = send.send(result);
    })
    .map_err(|_| "悬浮窗不可用")?;
    recv.recv_timeout(std::time::Duration::from_secs(2))
        .map_err(|_| "悬浮窗响应超时")?
}

#[test]
fn native_overlay_window() {
    if std::env::var("SQUAD_OVERLAY_TEST").as_deref() != Ok("1") {
        return;
    }
    unsafe {
        let previous = GetForegroundWindow();
        show(
            vec!["测试队友".into(), "Second".into()],
            ResolvedStyle::default(),
        )
        .unwrap();
        let hwnd = WINDOW.get();
        assert!(!hwnd.is_null());
        assert_ne!(IsWindowVisible(hwnd), 0);
        assert_eq!(GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & STYLES, STYLES);
        assert_eq!(GetForegroundWindow(), previous);
        let mut bounds = RECT::default();
        GetWindowRect(hwnd, &mut bounds);
        assert_ne!(
            WindowFromPoint(windows_sys::Win32::Foundation::POINT {
                x: bounds.left + 12,
                y: bounds.top + 12
            }),
            hwnd
        );
        UpdateWindow(hwnd);
        show(vec![], ResolvedStyle::default()).unwrap();
        assert_eq!(IsWindowVisible(hwnd), 0);
        clear();
        assert_eq!(IsWindow(hwnd), 0);
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn style_defaults_and_opacity_clamping() {
        let def = ResolvedStyle::from_option(None);
        assert_eq!(def.corner, Corner::TopLeft);
        assert_eq!(def.opacity, 227);
        assert_eq!(def.bg, 0x0027_1b18);
        assert_eq!(def.border, 0x0046_3732);
        assert_eq!(def.accent, 0x00a4_e964);
        assert_eq!(def.ink, 0x00ff_f7f3);
        assert_eq!(def.muted, 0x00a6_9d99);
        assert_eq!(def.self_status, None);

        assert_eq!(clamp_opacity(None), 227);
        assert_eq!(clamp_opacity(Some(0)), 110);
        assert_eq!(clamp_opacity(Some(109)), 110);
        assert_eq!(clamp_opacity(Some(110)), 110);
        assert_eq!(clamp_opacity(Some(180)), 180);
        assert_eq!(clamp_opacity(Some(255)), 255);
    }

    #[test]
    fn colorref_high_byte_masked() {
        assert_eq!(mask_colorref(0xff12_3456), 0x0012_3456);
        assert_eq!(mask_colorref(0x02ab_cdef), 0x00ab_cdef);
        assert_eq!(mask_colorref(0x0027_1b18), 0x0027_1b18);

        let style = ResolvedStyle::from_option(Some(OverlayStyle {
            bg: Some(0xaa11_2233),
            border: Some(0xbb44_5566),
            accent: Some(0xcc77_8899),
            ink: Some(0xddaa_bbcc),
            muted: Some(0xee00_1122),
            ..Default::default()
        }));
        assert_eq!(style.bg, 0x0011_2233);
        assert_eq!(style.border, 0x0044_5566);
        assert_eq!(style.accent, 0x0077_8899);
        assert_eq!(style.ink, 0x00aa_bbcc);
        assert_eq!(style.muted, 0x0000_1122);
    }

    #[test]
    fn self_status_parsing_and_visuals() {
        assert_eq!(parse_self_status(None), None);
        assert_eq!(parse_self_status(Some("")), None);
        assert_eq!(parse_self_status(Some("unknown")), None);
        assert_eq!(parse_self_status(Some("mic")), Some(SelfStatus::Mic));
        assert_eq!(parse_self_status(Some(" MIC ")), Some(SelfStatus::Mic));
        assert_eq!(parse_self_status(Some("muted")), Some(SelfStatus::Muted));
        assert_eq!(parse_self_status(Some("deaf")), Some(SelfStatus::Deaf));

        let mic_style = ResolvedStyle {
            self_status: Some(SelfStatus::Mic),
            ..Default::default()
        };
        assert_eq!(
            mic_style.self_status_visual(),
            Some((DEFAULT_ACCENT, DEFAULT_INK, "开麦"))
        );

        let muted_style = ResolvedStyle {
            self_status: Some(SelfStatus::Muted),
            ..Default::default()
        };
        assert_eq!(
            muted_style.self_status_visual(),
            Some((0x0052_52eb, DEFAULT_MUTED, "已闭麦"))
        );

        let deaf_style = ResolvedStyle {
            self_status: Some(SelfStatus::Deaf),
            ..Default::default()
        };
        assert_eq!(
            deaf_style.self_status_visual(),
            Some((0x0044_44ef, DEFAULT_MUTED, "已关耳机"))
        );
    }

    #[test]
    fn four_corner_positions_and_dpi() {
        let monitor = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };
        let work = RECT {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let w = 206;
        let h = 74;

        assert_eq!(
            compute_window_pos(monitor, work, w, h, Corner::TopLeft, 96),
            (18, 82)
        );
        assert_eq!(
            compute_window_pos(monitor, work, w, h, Corner::TopRight, 96),
            (1920 - 206 - 18, 82)
        );
        assert_eq!(
            compute_window_pos(monitor, work, w, h, Corner::BottomLeft, 96),
            (18, 1040 - 74 - 24)
        );
        assert_eq!(
            compute_window_pos(monitor, work, w, h, Corner::BottomRight, 96),
            (1920 - 206 - 18, 1040 - 74 - 24)
        );

        // 150% DPI (144) on an offset secondary monitor
        let mon2 = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        let work2 = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1020,
        };
        assert_eq!(
            compute_window_pos(mon2, work2, 309, 111, Corner::BottomRight, 144),
            (-309 - 27, 1020 - 111 - 36)
        );
    }

    #[test]
    fn content_height_calculation() {
        assert_eq!(compute_content_height_unscaled(false, 0), 0);
        assert_eq!(compute_content_height_unscaled(false, 1), 42);
        assert_eq!(compute_content_height_unscaled(false, 2), 74);
        assert_eq!(compute_content_height_unscaled(true, 0), 38);
        assert_eq!(compute_content_height_unscaled(true, 1), 77);
        assert_eq!(compute_content_height_unscaled(true, 2), 109);
    }

    #[test]
    fn overlay_style_json_camel_case() {
        let json = r#"{
            "corner": "bottom-right",
            "opacity": 90,
            "bg": 16777215,
            "selfStatus": "muted"
        }"#;
        let value: serde_json::Value = serde_json::from_str(json).unwrap();
        let parsed = OverlayStyle::from_json(&value);
        let resolved = ResolvedStyle::from_option(Some(parsed));
        assert_eq!(resolved.corner, Corner::BottomRight);
        assert_eq!(resolved.opacity, 110);
        assert_eq!(resolved.bg, 0x00ff_ffff);
        assert_eq!(resolved.self_status, Some(SelfStatus::Muted));
    }
}
