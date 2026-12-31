#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod audio;
#[cfg(windows)]
mod login;
#[cfg(windows)]
mod links;
#[cfg(windows)]
mod overlay;
#[cfg(windows)]
mod games;
#[cfg(windows)]
mod game_catalog;
#[cfg(windows)]
mod updates;
#[cfg(windows)]
mod media_cache;
mod resident;

fn main() {
    // Check the instance lock before registering hotkeys or creating a second webview.
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| resident::show(app)))
        .setup(resident::setup);
    #[cfg(windows)]
    let app = app.plugin(tauri_plugin_updater::Builder::new().build())
        .on_page_load(|view, _| {
            audio::stop_all_audio();
            let _ = view.run_on_main_thread(|| {
                overlay::clear();
                games::stop();
            });
        })
        .invoke_handler(tauri::generate_handler![
            audio::audio_windows, audio::start_audio, audio::stop_audio,
            login::seal_login, login::open_login, updates::windows_update, links::open_chat_link, links::open_transfer_folder,
            overlay::speaker_overlay, games::watch_games, games::scan_installed_games, games::game_scan_counts,
            media_cache::media_cache_has, media_cache::media_cache_read, media_cache::media_cache_write,
            media_cache::media_cache_stats, media_cache::media_cache_clear,
            media_cache::media_cache_open
        ]);
    app
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .run(tauri::generate_context!())
        .expect("SquadHub failed to start");
}
