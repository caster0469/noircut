mod ffmpeg;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            ffmpeg::check_ffmpeg_status,
            ffmpeg::probe_media,
            ffmpeg::export_mp4,
            ffmpeg::pick_save_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
