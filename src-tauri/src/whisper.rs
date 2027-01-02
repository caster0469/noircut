use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager};

use crate::ffmpeg::find_binary;

const MODEL_DIR_NAME: &str = "whisper-models";
const DOWNLOAD_PROGRESS_EVENT: &str = "whisper-download-progress";
const CHUNK_SIZE: usize = 64 * 1024;
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(120);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const BINARY_CANDIDATES: &[&str] = &["whisper-cli", "whisper-cpp"];

struct ModelDef {
    id: &'static str,
    label: &'static str,
    file_name: &'static str,
    description: &'static str,
    size_bytes: u64,
    recommended: bool,
    url: &'static str,
}

const MODEL_CATALOG: &[ModelDef] = &[
    ModelDef {
        id: "base",
        label: "軽量",
        file_name: "ggml-base.bin",
        description: "高速・省容量。動作確認や短い音声向け",
        size_bytes: 147_951_465,
        recommended: false,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
    },
    ModelDef {
        id: "small",
        label: "標準・おすすめ",
        file_name: "ggml-small.bin",
        description: "日本語の認識精度と速度のバランスが良好",
        size_bytes: 487_601_967,
        recommended: true,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
    },
    ModelDef {
        id: "medium",
        label: "高精度",
        file_name: "ggml-medium.bin",
        description: "高い日本語精度。容量・処理時間とも大きめ",
        size_bytes: 1_533_763_059,
        recommended: false,
        url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin",
    },
];

fn find_model_def(model_id: &str) -> Option<&'static ModelDef> {
    let trimmed = model_id.trim();
    MODEL_CATALOG.iter().find(|item| item.id == trimmed)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperBinaryStatus {
    pub available: bool,
    pub path: Option<String>,
    pub binary_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperModelSpec {
    pub id: String,
    pub label: String,
    pub file_name: String,
    pub description: String,
    pub size_bytes: u64,
    pub recommended: bool,
    pub url: String,
}

impl From<&ModelDef> for WhisperModelSpec {
    fn from(def: &ModelDef) -> Self {
        Self {
            id: def.id.to_string(),
            label: def.label.to_string(),
            file_name: def.file_name.to_string(),
            description: def.description.to_string(),
            size_bytes: def.size_bytes,
            recommended: def.recommended,
            url: def.url.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedModel {
    pub id: String,
    pub file_name: String,
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperDownloadProgress {
    pub model_id: String,
    pub file_name: String,
    pub status: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub progress: f64,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhisperStatus {
    pub available: bool,
    pub path: Option<String>,
    pub binary_name: Option<String>,
    pub models_dir: String,
    pub downloaded_models: Vec<DownloadedModel>,
    pub catalog: Vec<WhisperModelSpec>,
    pub active_downloads: Vec<WhisperDownloadProgress>,
}

struct DownloadEntry {
    cancel_flag: Arc<AtomicBool>,
    latest_progress: WhisperDownloadProgress,
}

#[derive(Default, Clone)]
pub struct DownloadManager {
    active: Arc<Mutex<HashMap<String, DownloadEntry>>>,
}

impl DownloadManager {
    fn start(&self, def: &ModelDef) -> Result<(Arc<AtomicBool>, ActiveDownloadGuard), String> {
        let mut map = self
            .active
            .lock()
            .map_err(|_| "ダウンロード状態のロックに失敗しました".to_string())?;

        if map.contains_key(def.id) {
            return Err("このモデルは既にダウンロード中です".to_string());
        }

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let initial = WhisperDownloadProgress {
            model_id: def.id.to_string(),
            file_name: def.file_name.to_string(),
            status: "starting".to_string(),
            downloaded_bytes: 0,
            total_bytes: Some(def.size_bytes),
            progress: 0.0,
            message: None,
        };
        map.insert(
            def.id.to_string(),
            DownloadEntry {
                cancel_flag: Arc::clone(&cancel_flag),
                latest_progress: initial,
            },
        );

        let guard = ActiveDownloadGuard {
            active: Arc::clone(&self.active),
            model_id: def.id.to_string(),
        };
        Ok((cancel_flag, guard))
    }

    fn update_progress(&self, progress: &WhisperDownloadProgress) {
        if let Ok(mut map) = self.active.lock() {
            if let Some(entry) = map.get_mut(&progress.model_id) {
                entry.latest_progress = progress.clone();
            }
        }
    }

    fn cancel(&self, model_id: &str) -> Result<bool, String> {
        let map = self
            .active
            .lock()
            .map_err(|_| "ダウンロード状態のロックに失敗しました".to_string())?;
        if let Some(entry) = map.get(model_id) {
            entry.cancel_flag.store(true, Ordering::Relaxed);
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn is_downloading(&self, model_id: &str) -> Result<bool, String> {
        let map = self
            .active
            .lock()
            .map_err(|_| "ダウンロード状態のロックに失敗しました".to_string())?;
        Ok(map.contains_key(model_id))
    }

    fn snapshot_active(&self) -> Vec<WhisperDownloadProgress> {
        self.active
            .lock()
            .map(|map| {
                let mut list: Vec<WhisperDownloadProgress> =
                    map.values().map(|entry| entry.latest_progress.clone()).collect();
                list.sort_by(|a, b| a.model_id.cmp(&b.model_id));
                list
            })
            .unwrap_or_default()
    }
}

struct ActiveDownloadGuard {
    active: Arc<Mutex<HashMap<String, DownloadEntry>>>,
    model_id: String,
}

impl Drop for ActiveDownloadGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.active.lock() {
            map.remove(&self.model_id);
        }
    }
}

fn emit_progress(
    app: &tauri::AppHandle,
    manager: &DownloadManager,
    progress: WhisperDownloadProgress,
) {
    if progress.status == "starting" || progress.status == "downloading" {
        manager.update_progress(&progress);
    }
    let _ = app.emit(DOWNLOAD_PROGRESS_EVENT, progress);
}

fn detect_whisper_binary() -> WhisperBinaryStatus {
    for candidate in BINARY_CANDIDATES {
        if let Some(path) = find_binary(candidate) {
            return WhisperBinaryStatus {
                available: true,
                path: Some(path.to_string_lossy().into_owned()),
                binary_name: Some((*candidate).to_string()),
            };
        }
    }

    WhisperBinaryStatus {
        available: false,
        path: None,
        binary_name: None,
    }
}

fn resolve_models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("アプリデータディレクトリを解決できませんでした: {err}"))?;
    Ok(data_dir.join(MODEL_DIR_NAME))
}

fn model_sort_rank(file_name: &str) -> usize {
    MODEL_CATALOG
        .iter()
        .position(|def| def.file_name == file_name)
        .unwrap_or(MODEL_CATALOG.len())
}

fn derive_model_id(file_name: &str) -> String {
    if let Some(def) = MODEL_CATALOG.iter().find(|def| def.file_name == file_name) {
        return def.id.to_string();
    }
    file_name
        .strip_prefix("ggml-")
        .and_then(|rest| rest.strip_suffix(".bin"))
        .or_else(|| file_name.strip_suffix(".bin"))
        .unwrap_or(file_name)
        .to_string()
}

fn scan_downloaded_models(models_dir: &Path) -> Vec<DownloadedModel> {
    let Ok(entries) = fs::read_dir(models_dir) else {
        return Vec::new();
    };

    let mut models = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_bin = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("bin"))
            .unwrap_or(false);
        if !is_bin {
            continue;
        }

        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() == 0 {
            continue;
        }

        let Some(file_name) = path.file_name().and_then(|n| n.to_str()).map(ToOwned::to_owned)
        else {
            continue;
        };

        models.push(DownloadedModel {
            id: derive_model_id(&file_name),
            file_name,
            path: path.to_string_lossy().into_owned(),
            size_bytes: meta.len(),
        });
    }

    models.sort_by(|a, b| {
        model_sort_rank(&a.file_name)
            .cmp(&model_sort_rank(&b.file_name))
            .then_with(|| a.file_name.cmp(&b.file_name))
    });
    models
}

fn compute_progress_pct(downloaded: u64, total: Option<u64>) -> f64 {
    match total {
        Some(len) if len > 0 => ((downloaded as f64 / len as f64) * 100.0).clamp(0.0, 100.0),
        _ => 0.0,
    }
}

fn cleanup_temp_file(path: &Path) {
    if path.exists() {
        let _ = fs::remove_file(path);
    }
}

enum DownloadOutcomeError {
    Cancelled,
    Failed(String),
}

fn format_ureq_error(err: ureq::Error) -> String {
    match err {
        ureq::Error::Status(code, response) => {
            let status_text = response.status_text();
            if status_text.is_empty() {
                format!("サーバーがエラーを返しました (HTTP {code})")
            } else {
                format!("サーバーがエラーを返しました (HTTP {code} {status_text})")
            }
        }
        ureq::Error::Transport(transport) => {
            format!("通信エラーが発生しました: {}", transport.message().unwrap_or("接続に失敗しました"))
        }
    }
}

fn download_model_sync(
    app: &tauri::AppHandle,
    manager: &DownloadManager,
    def: &'static ModelDef,
    models_dir: &Path,
    cancel_flag: &AtomicBool,
) -> Result<DownloadedModel, DownloadOutcomeError> {
    fs::create_dir_all(models_dir).map_err(|err| {
        DownloadOutcomeError::Failed(format!("モデル保存ディレクトリを作成できませんでした: {err}"))
    })?;

    let final_path = models_dir.join(def.file_name);
    let temp_path = models_dir.join(format!("{}.part", def.file_name));
    cleanup_temp_file(&temp_path);

    if cancel_flag.load(Ordering::Relaxed) {
        return Err(DownloadOutcomeError::Cancelled);
    }

    emit_progress(
        app,
        manager,
        WhisperDownloadProgress {
            model_id: def.id.to_string(),
            file_name: def.file_name.to_string(),
            status: "starting".to_string(),
            downloaded_bytes: 0,
            total_bytes: Some(def.size_bytes),
            progress: 0.0,
            message: None,
        },
    );

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout_read(READ_TIMEOUT)
        .redirects(10)
        .user_agent("NoirCut/0.1")
        .build();

    let response = agent
        .get(def.url)
        .call()
        .map_err(|err| DownloadOutcomeError::Failed(format_ureq_error(err)))?;

    let content_length = response
        .header("content-length")
        .and_then(|val| val.trim().parse::<u64>().ok())
        .filter(|&len| len > 0);
    let total_for_progress = content_length.or(Some(def.size_bytes));

    let mut reader = response.into_reader();
    let file = File::create(&temp_path).map_err(|err| {
        DownloadOutcomeError::Failed(format!("一時ファイルを作成できませんでした: {err}"))
    })?;
    let mut writer = BufWriter::new(file);
    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();
    let mut last_percent: u64 = u64::MAX;

    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            cleanup_temp_file(&temp_path);
            return Err(DownloadOutcomeError::Cancelled);
        }

        let bytes_read = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err) => {
                drop(writer);
                cleanup_temp_file(&temp_path);
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err(DownloadOutcomeError::Cancelled);
                }
                return Err(DownloadOutcomeError::Failed(format!(
                    "ダウンロードデータの受信に失敗しました: {err}"
                )));
            }
        };

        if let Err(err) = writer.write_all(&buffer[..bytes_read]) {
            drop(writer);
            cleanup_temp_file(&temp_path);
            return Err(DownloadOutcomeError::Failed(format!(
                "一時ファイルへの書き込みに失敗しました: {err}"
            )));
        }

        downloaded = downloaded.saturating_add(bytes_read as u64);
        let pct = compute_progress_pct(downloaded, total_for_progress);
        let whole_pct = pct.floor() as u64;

        if last_percent == u64::MAX
            || whole_pct > last_percent
            || last_emit.elapsed() >= PROGRESS_MIN_INTERVAL
        {
            last_percent = whole_pct;
            last_emit = Instant::now();
            emit_progress(
                app,
                manager,
                WhisperDownloadProgress {
                    model_id: def.id.to_string(),
                    file_name: def.file_name.to_string(),
                    status: "downloading".to_string(),
                    downloaded_bytes: downloaded,
                    total_bytes: total_for_progress,
                    progress: pct,
                    message: None,
                },
            );
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        drop(writer);
        cleanup_temp_file(&temp_path);
        return Err(DownloadOutcomeError::Cancelled);
    }

    if let Err(err) = writer.flush() {
        drop(writer);
        cleanup_temp_file(&temp_path);
        return Err(DownloadOutcomeError::Failed(format!(
            "一時ファイルの書き込み確定に失敗しました: {err}"
        )));
    }

    let inner_file = writer.into_inner().map_err(|err| {
        cleanup_temp_file(&temp_path);
        DownloadOutcomeError::Failed(format!("一時ファイルのフラッシュに失敗しました: {err}"))
    })?;
    if let Err(err) = inner_file.sync_all() {
        drop(inner_file);
        cleanup_temp_file(&temp_path);
        return Err(DownloadOutcomeError::Failed(format!(
            "一時ファイルの同期に失敗しました: {err}"
        )));
    }
    drop(inner_file);

    if downloaded == 0 {
        cleanup_temp_file(&temp_path);
        return Err(DownloadOutcomeError::Failed(
            "ダウンロードされたファイルが空でした".to_string(),
        ));
    }

    if let Some(expected) = content_length {
        if downloaded != expected {
            cleanup_temp_file(&temp_path);
            return Err(DownloadOutcomeError::Failed(format!(
                "ダウンロードが不完全です（受信 {downloaded} / 期待 {expected} バイト）"
            )));
        }
    }

    #[cfg(windows)]
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }

    if let Err(err) = fs::rename(&temp_path, &final_path) {
        cleanup_temp_file(&temp_path);
        return Err(DownloadOutcomeError::Failed(format!(
            "モデルファイルの配置に失敗しました: {err}"
        )));
    }

    Ok(DownloadedModel {
        id: def.id.to_string(),
        file_name: def.file_name.to_string(),
        path: final_path.to_string_lossy().into_owned(),
        size_bytes: downloaded,
    })
}

#[tauri::command]
pub fn check_whisper_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadManager>,
) -> Result<WhisperStatus, String> {
    let binary = detect_whisper_binary();
    let models_dir = resolve_models_dir(&app)?;
    let downloaded_models = scan_downloaded_models(&models_dir);
    let catalog = MODEL_CATALOG.iter().map(WhisperModelSpec::from).collect();
    let active_downloads = state.snapshot_active();

    Ok(WhisperStatus {
        available: binary.available,
        path: binary.path,
        binary_name: binary.binary_name,
        models_dir: models_dir.to_string_lossy().into_owned(),
        downloaded_models,
        catalog,
        active_downloads,
    })
}

#[tauri::command]
pub async fn download_whisper_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadManager>,
    model_id: String,
) -> Result<DownloadedModel, String> {
    let def = find_model_def(&model_id)
        .ok_or_else(|| format!("未対応のモデルIDです: {model_id}"))?;
    let models_dir = resolve_models_dir(&app)?;
    let manager = state.inner().clone();
    let (cancel_flag, guard) = manager.start(def)?;

    let app_handle = app.clone();
    let task_manager = manager.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let outcome = download_model_sync(
            &app_handle,
            &task_manager,
            def,
            &models_dir,
            &cancel_flag,
        );

        match outcome {
            Ok(model) => {
                emit_progress(
                    &app_handle,
                    &task_manager,
                    WhisperDownloadProgress {
                        model_id: def.id.to_string(),
                        file_name: def.file_name.to_string(),
                        status: "completed".to_string(),
                        downloaded_bytes: model.size_bytes,
                        total_bytes: Some(model.size_bytes),
                        progress: 100.0,
                        message: None,
                    },
                );
                Ok(model)
            }
            Err(DownloadOutcomeError::Cancelled) => {
                emit_progress(
                    &app_handle,
                    &task_manager,
                    WhisperDownloadProgress {
                        model_id: def.id.to_string(),
                        file_name: def.file_name.to_string(),
                        status: "cancelled".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: Some(def.size_bytes),
                        progress: 0.0,
                        message: Some("ダウンロードをキャンセルしました".to_string()),
                    },
                );
                Err("ダウンロードをキャンセルしました".to_string())
            }
            Err(DownloadOutcomeError::Failed(msg)) => {
                emit_progress(
                    &app_handle,
                    &task_manager,
                    WhisperDownloadProgress {
                        model_id: def.id.to_string(),
                        file_name: def.file_name.to_string(),
                        status: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: Some(def.size_bytes),
                        progress: 0.0,
                        message: Some(msg.clone()),
                    },
                );
                Err(msg)
            }
        }
    })
    .await
    .map_err(|err| format!("ダウンロードタスクが異常終了しました: {err}"))?;

    result
}

#[tauri::command]
pub fn cancel_whisper_download(
    state: tauri::State<'_, DownloadManager>,
    model_id: String,
) -> Result<bool, String> {
    let trimmed = model_id.trim();
    if find_model_def(trimmed).is_none() {
        return Err(format!("未対応のモデルIDです: {model_id}"));
    }
    state.cancel(trimmed)
}

#[tauri::command]
pub fn delete_whisper_model(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadManager>,
    model_id: String,
) -> Result<(), String> {
    let def = find_model_def(&model_id)
        .ok_or_else(|| format!("未対応のモデルIDです: {model_id}"))?;

    if state.is_downloading(def.id)? {
        return Err("ダウンロード中のモデルは削除できません。先にキャンセルしてください".to_string());
    }

    let models_dir = resolve_models_dir(&app)?;
    let target_path = models_dir.join(def.file_name);
    let temp_path = models_dir.join(format!("{}.part", def.file_name));
    cleanup_temp_file(&temp_path);

    if !target_path.exists() {
        return Err("指定されたモデルファイルが見つかりません".to_string());
    }

    fs::remove_file(&target_path)
        .map_err(|err| format!("モデルファイルの削除に失敗しました: {err}"))?;

    Ok(())
}
