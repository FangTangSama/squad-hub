use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, WindowEvent,
};

pub fn show(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
        let _ = main.emit("squad-background", false);
    }
}

fn install_tray(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 SquadHub", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "quit", "退出 SquadHub", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &exit])?;
    let mut tray = TrayIconBuilder::new()
        .tooltip("SquadHub")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    // Never hide the window if the system tray could not be created.
    let tray = install_tray(app).map_err(|err| eprintln!("Tray unavailable: {err}")).is_ok();
    if let Some(main) = app.get_webview_window("main") {
        let window = main.clone();
        main.on_window_event(move |event| {
            if matches!(event, WindowEvent::Resized(_)) && window.is_minimized().unwrap_or(false) {
                let _ = window.emit("squad-background", true);
                if tray { let _ = window.hide(); }
            } else if let WindowEvent::Focused(focused) = event {
                let _ = window.emit("squad-background", !*focused);
            }
        });
    }
    Ok(())
}
