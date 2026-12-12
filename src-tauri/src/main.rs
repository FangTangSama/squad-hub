#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod audio;
#[cfg(windows)]
mod login;

fn main() {
    let app = tauri::Builder::default();
    #[cfg(windows)]
    let app = app.on_page_load(|_, _| audio::stop_audio())
        .invoke_handler(tauri::generate_handler![
            audio::audio_windows, audio::start_audio, audio::stop_audio,
            login::seal_login, login::open_login
        ]);
    app
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .run(tauri::generate_context!())
        .expect("SquadHub failed to start");
}
