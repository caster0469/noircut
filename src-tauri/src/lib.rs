mod ffmpeg;
mod project_io;
mod whisper;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(whisper::DownloadManager::default())
        .invoke_handler(tauri::generate_handler![
            ffmpeg::check_ffmpeg_status,
            ffmpeg::probe_media,
            ffmpeg::generate_thumbnail,
            ffmpeg::generate_waveform,
            ffmpeg::detect_silence,
            ffmpeg::export_mp4,
            ffmpeg::pick_save_path,
            project_io::save_project,
            project_io::load_project,
            project_io::pick_project_save_path,
            project_io::pick_project_open_path,
            whisper::check_whisper_status,
            whisper::download_whisper_model,
            whisper::cancel_whisper_download,
            whisper::delete_whisper_model
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
