use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryStatus {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

impl BinaryStatus {
    fn unavailable() -> Self {
        Self {
            available: false,
            path: None,
            version: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub ffmpeg: BinaryStatus,
    pub ffprobe: BinaryStatus,
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

fn candidate_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let pathext = std::env::var_os("PATHEXT")
            .map(|v| v.to_string_lossy().into_owned())
            .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());
        let mut names: Vec<String> = pathext
            .split(';')
            .map(str::trim)
            .filter(|ext| !ext.is_empty())
            .map(|ext| format!("{name}{ext}"))
            .collect();
        names.push(name.to_string());
        names
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path_var| std::env::split_paths(&path_var).collect())
        .unwrap_or_default();

    #[cfg(unix)]
    for fallback in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let candidate = PathBuf::from(fallback);
        if !dirs.contains(&candidate) {
            dirs.push(candidate);
        }
    }

    dirs
}

pub(crate) fn find_binary(name: &str) -> Option<PathBuf> {
    let names = candidate_names(name);
    for dir in search_dirs() {
        for candidate in &names {
            let full_path = dir.join(candidate);
            if is_executable(&full_path) {
                return Some(full_path);
            }
        }
    }
    None
}

fn first_non_empty_line(bytes: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(bytes);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

pub(crate) fn new_command(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd
}

fn read_version(path: &Path) -> Option<String> {
    let mut cmd = new_command(path);
    cmd.arg("-version");

    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }

    first_non_empty_line(&output.stdout).or_else(|| first_non_empty_line(&output.stderr))
}

fn probe_binary(name: &str) -> BinaryStatus {
    let Some(path) = find_binary(name) else {
        return BinaryStatus::unavailable();
    };

    let path_str = path.to_string_lossy().into_owned();
    match read_version(&path) {
        Some(version) => BinaryStatus {
            available: true,
            path: Some(path_str),
            version: Some(version),
        },
        None => BinaryStatus {
            available: false,
            path: Some(path_str),
            version: None,
        },
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Image,
    Audio,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: MediaKind,
    pub duration_ms: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub codec: Option<String>,
    pub has_audio: bool,
    pub file_size: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    avg_frame_rate: Option<String>,
    r_frame_rate: Option<String>,
    duration: Option<String>,
    disposition: Option<FfprobeDisposition>,
}

#[derive(Debug, Deserialize)]
struct FfprobeDisposition {
    attached_pic: Option<i32>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "avif", "heic", "heif",
];
const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "mkv", "webm", "avi", "m4v", "mts", "m2ts", "wmv", "flv", "ogv", "mpg", "mpeg",
];
const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "wav", "flac", "aac", "m4a", "ogg", "opus", "wma", "aiff", "aif",
];

fn extension_lower(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
}

fn asset_id_from_path(path: &str) -> String {
    // Deterministic FNV-1a 64-bit hash so repeated probes yield stable IDs without extra crates.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in path.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("media-{hash:016x}")
}

fn parse_fraction(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }

    let parsed = if let Some((num_str, den_str)) = trimmed.split_once('/') {
        let num: f64 = num_str.trim().parse().ok()?;
        let den: f64 = den_str.trim().parse().ok()?;
        if !den.is_finite() || den == 0.0 {
            return None;
        }
        num / den
    } else {
        trimmed.parse::<f64>().ok()?
    };

    if parsed.is_finite() && parsed > 0.0 {
        Some((parsed * 1000.0).round() / 1000.0)
    } else {
        None
    }
}

fn parse_duration_ms(value: Option<&str>) -> Option<u64> {
    let secs: f64 = value?.trim().parse().ok()?;
    if secs.is_finite() && secs >= 0.0 {
        Some((secs * 1000.0).round() as u64)
    } else {
        None
    }
}

fn is_attached_pic(stream: &FfprobeStream) -> bool {
    stream
        .disposition
        .as_ref()
        .and_then(|d| d.attached_pic)
        .unwrap_or(0)
        != 0
}

fn probe_media_sync(raw_path: String) -> Result<MediaAsset, String> {
    let trimmed = raw_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("ファイルパスが空です".to_string());
    }

    let path = Path::new(&trimmed);
    let metadata = std::fs::metadata(path)
        .map_err(|_| "ファイルが見つかりません".to_string())?;
    if !metadata.is_file() {
        return Err("ファイル以外の項目は読み込めません".to_string());
    }

    let ext = extension_lower(path).unwrap_or_default();
    let is_image_ext = IMAGE_EXTENSIONS.contains(&ext.as_str());
    let is_video_ext = VIDEO_EXTENSIONS.contains(&ext.as_str());
    let is_audio_ext = AUDIO_EXTENSIONS.contains(&ext.as_str());

    if !is_image_ext && !is_video_ext && !is_audio_ext {
        let label = if ext.is_empty() {
            "拡張子なし".to_string()
        } else {
            format!(".{ext}")
        };
        return Err(format!("未対応のファイル形式です（{label}）"));
    }

    let ffprobe_path = find_binary("ffprobe")
        .ok_or_else(|| "ffprobe が見つかりません".to_string())?;

    let mut cmd = new_command(&ffprobe_path);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(path);

    let output = cmd
        .output()
        .map_err(|err| format!("ffprobe の実行に失敗しました: {err}"))?;

    if !output.status.success() || output.stdout.is_empty() {
        return Err("ファイルを解析できませんでした（破損または未対応の形式）".to_string());
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)
        .map_err(|_| "ffprobe の出力を解析できませんでした".to_string())?;

    let video_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video") && !is_attached_pic(s));
    let audio_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let kind = if is_image_ext && video_stream.is_some() {
        MediaKind::Image
    } else if video_stream.is_some() && !is_audio_ext {
        MediaKind::Video
    } else if audio_stream.is_some() {
        MediaKind::Audio
    } else {
        return Err("有効な動画・画像・音声ストリームが見つかりません".to_string());
    };

    let (width, height, fps, video_codec) = match (kind, video_stream) {
        (MediaKind::Audio, _) | (_, None) => (None, None, None, None),
        (MediaKind::Image, Some(stream)) => (
            stream.width,
            stream.height,
            None,
            stream.codec_name.clone(),
        ),
        (MediaKind::Video, Some(stream)) => {
            let fps = stream
                .avg_frame_rate
                .as_deref()
                .and_then(parse_fraction)
                .or_else(|| stream.r_frame_rate.as_deref().and_then(parse_fraction));
            (stream.width, stream.height, fps, stream.codec_name.clone())
        }
    };

    let audio_codec = audio_stream.and_then(|s| s.codec_name.clone());
    let has_audio = audio_stream.is_some();

    let duration_ms = match kind {
        MediaKind::Image => 0,
        MediaKind::Video | MediaKind::Audio => parsed
            .format
            .as_ref()
            .and_then(|f| parse_duration_ms(f.duration.as_deref()))
            .or_else(|| video_stream.and_then(|s| parse_duration_ms(s.duration.as_deref())))
            .or_else(|| audio_stream.and_then(|s| parse_duration_ms(s.duration.as_deref())))
            .unwrap_or(0),
    };

    let codec = match kind {
        MediaKind::Audio => audio_codec.clone(),
        MediaKind::Video | MediaKind::Image => video_codec.clone().or_else(|| audio_codec.clone()),
    };

    let file_size = Some(metadata.len());

    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| trimmed.clone());

    Ok(MediaAsset {
        id: asset_id_from_path(&trimmed),
        path: trimmed,
        name,
        kind,
        duration_ms,
        width,
        height,
        fps,
        video_codec,
        audio_codec,
        codec,
        has_audio,
        file_size,
    })
}

#[tauri::command]
pub async fn check_ffmpeg_status() -> FfmpegStatus {
    tauri::async_runtime::spawn_blocking(|| FfmpegStatus {
        ffmpeg: probe_binary("ffmpeg"),
        ffprobe: probe_binary("ffprobe"),
    })
    .await
    .unwrap_or_else(|_| FfmpegStatus {
        ffmpeg: BinaryStatus::unavailable(),
        ffprobe: BinaryStatus::unavailable(),
    })
}

#[tauri::command]
pub async fn probe_media(path: String) -> Result<MediaAsset, String> {
    tauri::async_runtime::spawn_blocking(move || probe_media_sync(path))
        .await
        .map_err(|err| format!("メタデータ取得タスクが失敗しました: {err}"))?
}

fn default_true() -> bool {
    true
}

fn default_volume() -> f64 {
    1.0
}

fn default_one() -> f64 {
    1.0
}

fn default_font_size() -> f64 {
    48.0
}

fn default_white() -> String {
    "#FFFFFF".to_string()
}

fn default_black() -> String {
    "#000000".to_string()
}

fn default_outline_width() -> f64 {
    3.0
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTransformInput {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default = "default_one")]
    pub scale_x: f64,
    #[serde(default = "default_one")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
}

impl Default for ExportTransformInput {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation: 0.0,
            opacity: 1.0,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTextStyleInput {
    #[serde(default = "default_font_size")]
    pub font_size: f64,
    #[serde(default = "default_white")]
    pub color: String,
    #[serde(default = "default_true")]
    pub outline_enabled: bool,
    #[serde(default = "default_black")]
    pub outline_color: String,
    #[serde(default = "default_outline_width")]
    pub outline_width: f64,
    #[serde(default = "default_true")]
    pub shadow_enabled: bool,
    #[serde(default)]
    pub background_enabled: bool,
    #[serde(default = "default_black")]
    pub background_color: String,
}

impl Default for ExportTextStyleInput {
    fn default() -> Self {
        Self {
            font_size: 48.0,
            color: "#FFFFFF".to_string(),
            outline_enabled: true,
            outline_color: "#000000".to_string(),
            outline_width: 3.0,
            shadow_enabled: true,
            background_enabled: false,
            background_color: "#000000".to_string(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTextClipInput {
    pub text: String,
    pub start_ms: u64,
    pub duration_ms: u64,
    #[serde(default)]
    pub track_order: usize,
    #[serde(default)]
    pub transform: Option<ExportTransformInput>,
    #[serde(default)]
    pub style: Option<ExportTextStyleInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportClipInput {
    pub path: String,
    pub start_ms: u64,
    pub duration_ms: u64,
    #[serde(default)]
    pub source_in_ms: u64,
    pub kind: String,
    #[serde(default = "default_true")]
    pub has_audio: bool,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default)]
    pub volume_db: Option<f64>,
    #[serde(default = "default_one")]
    pub playback_rate: f64,
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    #[serde(default)]
    pub transform: Option<ExportTransformInput>,
    #[serde(default)]
    pub track_order: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub ref_width: Option<u32>,
    #[serde(default)]
    pub ref_height: Option<u32>,
    pub fps: f64,
    #[serde(default)]
    pub video_clips: Vec<ExportClipInput>,
    #[serde(default)]
    pub audio_clips: Vec<ExportClipInput>,
    #[serde(default)]
    pub text_clips: Vec<ExportTextClipInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_path: String,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VideoSegmentKind {
    Video,
    Image,
}

struct InputSliceKey {
    path: String,
    source_in_ms: u64,
    duration_ms: u64,
    input_idx: usize,
}

struct TempFileGuard(Vec<PathBuf>);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn format_sec(ms: u64) -> String {
    format!("{:.3}", ms as f64 / 1000.0)
}

fn format_fps(fps: f64) -> String {
    let rounded = fps.round();
    if (fps - rounded).abs() < 0.001 {
        format!("{}", rounded as u32)
    } else {
        let s = format!("{fps:.3}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn clamp_playback_rate(rate: f64) -> f64 {
    if !rate.is_finite() || rate <= 0.0 {
        1.0
    } else {
        rate.clamp(0.25, 4.0)
    }
}

fn normalized_transform(input: Option<&ExportTransformInput>) -> ExportTransformInput {
    let raw = input.cloned().unwrap_or_default();
    ExportTransformInput {
        x: if raw.x.is_finite() { raw.x } else { 0.0 },
        y: if raw.y.is_finite() { raw.y } else { 0.0 },
        scale_x: if raw.scale_x.is_finite() && raw.scale_x > 0.0 {
            raw.scale_x.clamp(0.05, 10.0)
        } else {
            1.0
        },
        scale_y: if raw.scale_y.is_finite() && raw.scale_y > 0.0 {
            raw.scale_y.clamp(0.05, 10.0)
        } else {
            1.0
        },
        rotation: if raw.rotation.is_finite() {
            raw.rotation
        } else {
            0.0
        },
        opacity: if raw.opacity.is_finite() {
            raw.opacity.clamp(0.0, 1.0)
        } else {
            1.0
        },
    }
}

fn has_non_identity_transform(t: &ExportTransformInput) -> bool {
    t.x.abs() > 0.01
        || t.y.abs() > 0.01
        || t.rotation.abs() > 0.01
        || (t.scale_x - 1.0).abs() > 0.001
        || (t.scale_y - 1.0).abs() > 0.001
        || (t.opacity - 1.0).abs() > 0.001
}

/// Build `atempo` chain keeping every stage within FFmpeg's [0.5, 2.0] range.
fn build_atempo_filters(rate: f64) -> Vec<String> {
    let mut remaining = clamp_playback_rate(rate);
    let mut filters = Vec::new();
    while remaining > 2.0 + 1e-4 {
        filters.push("atempo=2.0".to_string());
        remaining /= 2.0;
    }
    while remaining < 0.5 - 1e-4 {
        filters.push("atempo=0.5".to_string());
        remaining /= 0.5;
    }
    if (remaining - 1.0).abs() > 0.001 {
        filters.push(format!("atempo={remaining:.4}"));
    }
    filters
}

fn build_volume_filter(volume: f64, volume_db: Option<f64>) -> Option<String> {
    if let Some(db) = volume_db {
        if db.is_finite() {
            if db <= -59.9 {
                return Some("volume=0".to_string());
            }
            let clamped = db.clamp(-60.0, 12.0);
            if clamped.abs() > 0.05 {
                return Some(format!("volume={clamped:.2}dB"));
            }
            return None;
        }
    }
    let vol = if volume.is_finite() && volume >= 0.0 {
        volume.min(4.0)
    } else {
        1.0
    };
    if vol <= 0.001 {
        Some("volume=0".to_string())
    } else if (vol - 1.0).abs() > 0.001 {
        let db = (20.0 * vol.log10()).clamp(-60.0, 12.0);
        Some(format!("volume={db:.2}dB"))
    } else {
        None
    }
}

fn escape_ffmpeg_filter_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut escaped = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            ':' | '\'' | ',' | ';' | '[' | ']' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn parse_css_color_to_ffmpeg(raw: &str, default_rgb: u32, alpha_mul: f64) -> String {
    let trimmed = raw.trim();
    let mul = alpha_mul.clamp(0.0, 1.0);
    let mut rgb = default_rgb;
    let mut base_alpha = 1.0_f64;

    if let Some(hex) = trimmed.strip_prefix('#') {
        if hex.len() == 3 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            let mut chars = hex.chars();
            let r = chars.next().and_then(|c| c.to_digit(16)).unwrap_or(0) * 17;
            let g = chars.next().and_then(|c| c.to_digit(16)).unwrap_or(0) * 17;
            let b = chars.next().and_then(|c| c.to_digit(16)).unwrap_or(0) * 17;
            rgb = (r << 16) | (g << 8) | b;
        } else if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            if let Ok(parsed) = u32::from_str_radix(hex, 16) {
                rgb = parsed;
            }
        } else if hex.len() == 8 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            if let Ok(parsed) = u32::from_str_radix(&hex[..6], 16) {
                rgb = parsed;
            }
            if let Ok(a) = u8::from_str_radix(&hex[6..8], 16) {
                base_alpha = f64::from(a) / 255.0;
            }
        }
    } else if let Some(inner) = trimmed
        .strip_prefix("rgba(")
        .or_else(|| trimmed.strip_prefix("RGBA("))
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if parts.len() == 4 {
            let r = parts[0].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            let g = parts[1].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            let b = parts[2].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            let a = parts[3].parse::<f64>().unwrap_or(1.0).clamp(0.0, 1.0);
            rgb = (r << 16) | (g << 8) | b;
            base_alpha = a;
        }
    } else if let Some(inner) = trimmed
        .strip_prefix("rgb(")
        .or_else(|| trimmed.strip_prefix("RGB("))
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if parts.len() == 3 {
            let r = parts[0].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            let g = parts[1].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            let b = parts[2].parse::<f64>().unwrap_or(0.0).clamp(0.0, 255.0) as u32;
            rgb = (r << 16) | (g << 8) | b;
        }
    }

    let final_alpha = (base_alpha * mul).clamp(0.0, 1.0);
    if final_alpha >= 0.999 {
        format!("0x{rgb:06X}")
    } else {
        format!("0x{rgb:06X}@{final_alpha:.3}")
    }
}

fn find_japanese_font() -> Option<PathBuf> {
    #[cfg(unix)]
    if let Some(fc_match) = find_binary("fc-match") {
        let mut cmd = new_command(&fc_match);
        cmd.args(["-f", "%{file}", ":lang=ja"]);
        if let Ok(output) = cmd.output() {
            if output.status.success() {
                let candidate = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !candidate.is_empty() {
                    let path = PathBuf::from(candidate);
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    let candidates: Vec<PathBuf> = [
        "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc",
        "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/AquaKana.ttc",
        "/Library/Fonts/Arial Unicode.ttf",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();

    #[cfg(target_os = "windows")]
    let candidates: Vec<PathBuf> = {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".to_string());
        let fonts_dir = PathBuf::from(windir).join("Fonts");
        [
            "YuGothB.ttc",
            "YuGothM.ttc",
            "YuGothR.ttc",
            "meiryob.ttc",
            "meiryo.ttc",
            "msgothic.ttc",
            "NotoSansJP-Regular.ttf",
            "arial.ttf",
        ]
        .iter()
        .map(|name| fonts_dir.join(name))
        .collect()
    };

    #[cfg(all(unix, not(target_os = "macos")))]
    let candidates: Vec<PathBuf> = [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansJP-Regular.otf",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf",
        "/usr/share/fonts/truetype/takao-gothic/TakaoPGothic.ttf",
        "/usr/share/fonts/truetype/ipafont-gothic/ipagp.ttf",
        "/usr/share/fonts/truetype/vlgothic/VL-PGothic-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();

    candidates.into_iter().find(|p| p.is_file())
}

fn append_transformed_visual_filters(
    filter_parts: &mut Vec<String>,
    seg_idx: usize,
    seg_label: &str,
    fg_chain_prefix: String,
    is_image: bool,
    transform: &ExportTransformInput,
    width: u32,
    height: u32,
    ref_width: f64,
    ref_height: f64,
    fps_str: &str,
    seg_dur_s: &str,
) {
    let bg_label = format!("[bg{seg_idx}]");
    let fg_label = format!("[fg{seg_idx}]");
    filter_parts.push(format!(
        "color=c=black:s={width}x{height}:r={fps_str}:d={seg_dur_s},setsar=1,format=rgba{bg_label}"
    ));

    let mut fg = fg_chain_prefix;
    if is_image {
        fg.push_str(",format=rgba");
        fg.push_str(&format!(
            ",scale={width}:{height}:force_original_aspect_ratio=decrease,setsar=1"
        ));
    } else {
        fg.push_str(&format!(
            ",scale={width}:{height}:force_original_aspect_ratio=decrease:out_range=tv,setsar=1"
        ));
    }

    if (transform.scale_x - 1.0).abs() > 0.001 || (transform.scale_y - 1.0).abs() > 0.001 {
        fg.push_str(&format!(
            ",scale=w='max(2,round(iw*{:.4}/2)*2)':h='max(2,round(ih*{:.4}/2)*2)'",
            transform.scale_x, transform.scale_y
        ));
    }

    if !is_image {
        fg.push_str(",format=rgba");
    }

    if transform.rotation.abs() > 0.01 {
        let rad = transform.rotation * std::f64::consts::PI / 180.0;
        fg.push_str(&format!(
            ",rotate={rad:.6}:ow='rotw({rad:.6})':oh='roth({rad:.6})':fillcolor=0x00000000"
        ));
    }

    if transform.opacity < 1.0 - 0.001 {
        fg.push_str(&format!(",colorchannelmixer=aa={:.4}", transform.opacity));
    }

    fg.push_str(&format!(",fps={fps_str},setsar=1{fg_label}"));
    filter_parts.push(fg);

    let tx = transform.x * (width as f64 / ref_width);
    let ty = transform.y * (height as f64 / ref_height);
    filter_parts.push(format!(
        "{bg_label}{fg_label}overlay=x='(W-w)/2+({tx:.2})':y='(H-h)/2+({ty:.2})':eof_action=repeat:format=rgb,scale=out_range=tv,setsar=1,format=yuv420p{seg_label}"
    ));
}

fn build_drawtext_filter(
    text_file: &Path,
    font_path: Option<&Path>,
    style: &ExportTextStyleInput,
    transform: &ExportTransformInput,
    height_ratio: f64,
    x_expr: &str,
    y_expr: &str,
    enable_expr: Option<&str>,
) -> String {
    let scale_avg = (transform.scale_x.abs() + transform.scale_y.abs()) / 2.0;
    let raw_font_size = if style.font_size.is_finite() && style.font_size > 0.0 {
        style.font_size
    } else {
        48.0
    };
    let font_size = (raw_font_size * height_ratio * scale_avg).round().max(8.0);
    let line_spacing = (font_size * 0.3).round().max(2.0);
    let opacity = transform.opacity.clamp(0.0, 1.0);
    let font_color = parse_css_color_to_ffmpeg(&style.color, 0xFFFFFF, opacity);

    let mut opts: Vec<String> = Vec::new();
    if let Some(font) = font_path {
        opts.push(format!("fontfile={}", escape_ffmpeg_filter_path(font)));
    }
    opts.push(format!("textfile={}", escape_ffmpeg_filter_path(text_file)));
    opts.push("expansion=none".to_string());
    opts.push(format!("fontsize={font_size:.0}"));
    opts.push(format!("line_spacing={line_spacing:.0}"));
    opts.push(format!("fontcolor={font_color}"));

    if style.outline_enabled {
        let outline_w = (style.outline_width.max(0.5) * height_ratio * scale_avg)
            .round()
            .max(1.0);
        let outline_color = parse_css_color_to_ffmpeg(&style.outline_color, 0x000000, opacity);
        opts.push(format!("borderw={outline_w:.0}"));
        opts.push(format!("bordercolor={outline_color}"));
    }

    if style.shadow_enabled {
        let shadow_y = (2.0 * height_ratio).round().max(1.0);
        let shadow_alpha = (0.85 * opacity).clamp(0.0, 1.0);
        opts.push("shadowx=0".to_string());
        opts.push(format!("shadowy={shadow_y:.0}"));
        opts.push(format!("shadowcolor=0x000000@{shadow_alpha:.3}"));
    }

    if style.background_enabled {
        let pad = (font_size * 0.18).round().max(2.0);
        let bg_color = parse_css_color_to_ffmpeg(&style.background_color, 0x000000, opacity);
        opts.push("box=1".to_string());
        opts.push(format!("boxcolor={bg_color}"));
        opts.push(format!("boxborderw={pad:.0}"));
    }

    opts.push(format!("x='{x_expr}'"));
    opts.push(format!("y='{y_expr}'"));
    if let Some(enable) = enable_expr {
        opts.push(format!("enable='{enable}'"));
    }

    format!("drawtext={}", opts.join(":"))
}

fn stderr_tail(bytes: &[u8], max_lines: usize, max_chars: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return "stderr 出力なし".to_string();
    }
    let start = lines.len().saturating_sub(max_lines);
    let joined = lines[start..].join("\n");
    let char_count = joined.chars().count();
    if char_count > max_chars {
        let skipped = char_count - max_chars;
        let tail: String = joined.chars().skip(skipped).collect();
        format!("…{tail}")
    } else {
        joined
    }
}

pub(crate) fn resolve_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

fn resolve_output_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("出力先パスが空です".to_string());
    }

    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = resolve_home_dir()
            .ok_or_else(|| "ホームディレクトリを解決できませんでした".to_string())?;
        home.join(rest)
    } else if trimmed == "~" {
        return Err("出力ファイル名を指定してください".to_string());
    } else {
        let path = PathBuf::from(trimmed);
        if path.is_relative() && path.components().count() == 1 {
            if let Some(home) = resolve_home_dir() {
                let desktop = home.join("Desktop");
                if desktop.is_dir() {
                    desktop.join(path)
                } else {
                    home.join(path)
                }
            } else {
                path
            }
        } else {
            path
        }
    };

    if let Some(parent) = expanded.parent() {
        if !parent.as_os_str().is_empty() && !parent.is_dir() {
            return Err(format!("出力先フォルダが存在しません: {}", parent.display()));
        }
    }

    Ok(expanded)
}

fn validate_clip_file(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    let meta = std::fs::metadata(p)
        .map_err(|_| format!("素材ファイルが見つかりません: {path}"))?;
    if !meta.is_file() {
        return Err(format!("素材パスがファイルではありません: {path}"));
    }
    Ok(())
}

fn build_ffmpeg_export_args(
    request: &ExportRequest,
    output_path: &Path,
    width: u32,
    height: u32,
    fps: f64,
) -> Result<(Vec<String>, u64, Vec<PathBuf>), String> {
    let video_clips: Vec<&ExportClipInput> = request
        .video_clips
        .iter()
        .filter(|c| c.duration_ms > 0 && !c.path.trim().is_empty())
        .collect();
    let audio_clips: Vec<&ExportClipInput> = request
        .audio_clips
        .iter()
        .filter(|c| c.duration_ms > 0 && !c.path.trim().is_empty() && c.has_audio)
        .collect();
    let mut text_clips: Vec<&ExportTextClipInput> = request
        .text_clips
        .iter()
        .filter(|c| c.duration_ms > 0 && !c.text.trim().is_empty())
        .collect();
    // Draw higher track_order first so lower track_order sits on top (matches PreviewMonitor).
    text_clips.sort_by(|a, b| b.track_order.cmp(&a.track_order));

    if video_clips.is_empty() && audio_clips.is_empty() && text_clips.is_empty() {
        return Err("書き出すクリップがタイムラインにありません".to_string());
    }

    for clip in video_clips.iter().chain(audio_clips.iter()) {
        validate_clip_file(clip.path.trim())?;
    }

    let mut total_duration_ms: u64 = 0;
    for clip in video_clips.iter().chain(audio_clips.iter()) {
        let end = clip.start_ms.saturating_add(clip.duration_ms);
        if end > total_duration_ms {
            total_duration_ms = end;
        }
    }
    for clip in &text_clips {
        let end = clip.start_ms.saturating_add(clip.duration_ms);
        if end > total_duration_ms {
            total_duration_ms = end;
        }
    }
    if total_duration_ms == 0 {
        return Err("書き出し尺が 0ms です".to_string());
    }

    let ref_width = request
        .ref_width
        .filter(|&w| w > 0)
        .unwrap_or(1920) as f64;
    let ref_height = request
        .ref_height
        .filter(|&h| h > 0)
        .unwrap_or(1080) as f64;
    let height_ratio = height as f64 / ref_height;
    let width_ratio = width as f64 / ref_width;

    let fps_str = format_fps(fps);
    let total_sec = format_sec(total_duration_ms);

    let mut input_args: Vec<String> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut next_input_idx: usize = 0;
    let mut video_slices: Vec<InputSliceKey> = Vec::new();
    let mut used_audio_inputs: std::collections::HashSet<usize> = std::collections::HashSet::new();
    let mut temp_files: Vec<PathBuf> = Vec::new();

    let video_out_label = if text_clips.is_empty() {
        "[vout]"
    } else {
        "[vbase]"
    };

    // Build contiguous non-overlapping video timeline segments using trim + concat.
    if video_clips.is_empty() {
        filter_parts.push(format!(
            "color=c=black:s={width}x{height}:r={fps_str}:d={total_sec},setsar=1,format=yuv420p{video_out_label}"
        ));
    } else {
        let mut boundaries: Vec<u64> = vec![0, total_duration_ms];
        for clip in &video_clips {
            boundaries.push(clip.start_ms);
            boundaries.push(clip.start_ms.saturating_add(clip.duration_ms));
        }
        boundaries.sort_unstable();
        boundaries.dedup();

        let mut video_seg_labels: Vec<String> = Vec::new();

        for window in boundaries.windows(2) {
            let seg_start = window[0];
            let seg_end = window[1];
            if seg_end <= seg_start {
                continue;
            }
            let seg_dur_ms = seg_end - seg_start;
            let seg_dur_s = format_sec(seg_dur_ms);
            let seg_idx = video_seg_labels.len();
            let seg_label = format!("[vseg{seg_idx}]");

            // Lowest track_order sits on top (e.g. V2 = 0 above V1 = 1).
            let active = video_clips
                .iter()
                .filter(|c| {
                    c.start_ms <= seg_start && c.start_ms.saturating_add(c.duration_ms) >= seg_end
                })
                .min_by_key(|c| c.track_order)
                .copied();

            match active {
                None => {
                    filter_parts.push(format!(
                        "color=c=black:s={width}x{height}:r={fps_str}:d={seg_dur_s},setsar=1,format=yuv420p{seg_label}"
                    ));
                }
                Some(clip) => {
                    let clip_path = clip.path.trim().to_string();
                    let is_image_ext = extension_lower(Path::new(&clip_path))
                        .map(|ext| IMAGE_EXTENSIONS.contains(&ext.as_str()))
                        .unwrap_or(false);
                    let seg_kind = if clip.kind.eq_ignore_ascii_case("image") || is_image_ext {
                        VideoSegmentKind::Image
                    } else {
                        VideoSegmentKind::Video
                    };
                    let transform = normalized_transform(clip.transform.as_ref());
                    let use_transform = has_non_identity_transform(&transform);
                    let in_idx = next_input_idx;
                    next_input_idx += 1;

                    match seg_kind {
                        VideoSegmentKind::Image => {
                            input_args.push("-loop".to_string());
                            input_args.push("1".to_string());
                            input_args.push("-framerate".to_string());
                            input_args.push(fps_str.clone());
                            input_args.push("-t".to_string());
                            input_args.push(seg_dur_s.clone());
                            input_args.push("-i".to_string());
                            input_args.push(clip_path);

                            let prefix = format!(
                                "[{in_idx}:v]trim=start=0:duration={seg_dur_s},setpts=PTS-STARTPTS"
                            );
                            if use_transform {
                                append_transformed_visual_filters(
                                    &mut filter_parts,
                                    seg_idx,
                                    &seg_label,
                                    prefix,
                                    true,
                                    &transform,
                                    width,
                                    height,
                                    ref_width,
                                    ref_height,
                                    &fps_str,
                                    &seg_dur_s,
                                );
                            } else {
                                let bg_label = format!("[bg{seg_idx}]");
                                let fg_label = format!("[fg{seg_idx}]");
                                filter_parts.push(format!(
                                    "color=c=black:s={width}x{height}:r={fps_str}:d={seg_dur_s},setsar=1,format=yuv420p{bg_label}"
                                ));
                                filter_parts.push(format!(
                                    "{prefix},scale={width}:{height}:force_original_aspect_ratio=decrease:out_range=tv,fps={fps_str},setsar=1{fg_label}"
                                ));
                                filter_parts.push(format!(
                                    "{bg_label}{fg_label}overlay=(W-w)/2:(H-h)/2:eof_action=repeat,setsar=1,format=yuv420p{seg_label}"
                                ));
                            }
                        }
                        VideoSegmentKind::Video => {
                            let rate = clamp_playback_rate(clip.playback_rate);
                            let speed_changed = (rate - 1.0).abs() > 0.001;
                            let seg_offset_ms = seg_start.saturating_sub(clip.start_ms);
                            let seg_in_ms = clip
                                .source_in_ms
                                .saturating_add((seg_offset_ms as f64 * rate).round() as u64);
                            let src_dur_ms = if speed_changed {
                                ((seg_dur_ms as f64) * rate).round().max(1.0) as u64
                            } else {
                                seg_dur_ms
                            };
                            let src_dur_s = format_sec(src_dur_ms);

                            input_args.push("-ss".to_string());
                            input_args.push(format_sec(seg_in_ms));
                            input_args.push("-t".to_string());
                            input_args.push(src_dur_s.clone());
                            input_args.push("-i".to_string());
                            input_args.push(clip_path.clone());
                            video_slices.push(InputSliceKey {
                                path: clip_path,
                                source_in_ms: seg_in_ms,
                                duration_ms: src_dur_ms,
                                input_idx: in_idx,
                            });

                            let prefix = if speed_changed {
                                format!(
                                    "[{in_idx}:v]setpts=PTS-STARTPTS,trim=start=0:duration={src_dur_s},setpts=(PTS-STARTPTS)/{rate:.4},fps={fps_str},trim=start=0:duration={seg_dur_s},setpts=PTS-STARTPTS"
                                )
                            } else {
                                format!(
                                    "[{in_idx}:v]setpts=PTS-STARTPTS,trim=start=0:duration={seg_dur_s},setpts=PTS-STARTPTS"
                                )
                            };

                            if use_transform {
                                append_transformed_visual_filters(
                                    &mut filter_parts,
                                    seg_idx,
                                    &seg_label,
                                    prefix,
                                    false,
                                    &transform,
                                    width,
                                    height,
                                    ref_width,
                                    ref_height,
                                    &fps_str,
                                    &seg_dur_s,
                                );
                            } else {
                                filter_parts.push(format!(
                                    "{prefix},scale={width}:{height}:force_original_aspect_ratio=decrease:out_range=tv,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,fps={fps_str},setsar=1,format=yuv420p{seg_label}"
                                ));
                            }
                        }
                    }
                }
            }

            video_seg_labels.push(seg_label);
        }

        if video_seg_labels.len() == 1 {
            let only = &video_seg_labels[0];
            filter_parts.push(format!("{only}format=yuv420p{video_out_label}"));
        } else {
            let joined = video_seg_labels.join("");
            filter_parts.push(format!(
                "{joined}concat=n={}:v=1:a=0,format=yuv420p{video_out_label}",
                video_seg_labels.len()
            ));
        }
    }

    // Composite T1 text clips via drawtext (and rotated transparent overlay when needed).
    if !text_clips.is_empty() {
        let font_path = find_japanese_font();
        let temp_dir = std::env::temp_dir();
        let mut current_label = "[vbase]".to_string();
        let mut current_is_rgba = false;

        for (idx, clip) in text_clips.iter().enumerate() {
            let is_last = idx + 1 == text_clips.len();
            let out_label = if is_last {
                "[vout]".to_string()
            } else {
                format!("[vtxt{idx}]")
            };

            let seq = TEMP_FILE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let text_file = temp_dir.join(format!("noircut-text-{}-{seq}.txt", std::process::id()));
            let normalized_text = clip.text.replace("\r\n", "\n").replace('\r', "\n");
            std::fs::write(&text_file, normalized_text.as_bytes()).map_err(|err| {
                let _ = TempFileGuard(std::mem::take(&mut temp_files));
                format!("テキスト一時ファイルの作成に失敗しました: {err}")
            })?;
            temp_files.push(text_file.clone());

            let style = clip.style.clone().unwrap_or_default();
            let transform = normalized_transform(clip.transform.as_ref());
            let start_s = format_sec(clip.start_ms);
            let end_s = format_sec(clip.start_ms.saturating_add(clip.duration_ms));
            let tx = transform.x * width_ratio;
            let ty = transform.y * height_ratio;

            if transform.rotation.abs() > 0.01 {
                let clip_dur_s = format_sec(clip.duration_ms);
                let canvas_label = format!("[tcan{idx}]");
                let draw_filter = build_drawtext_filter(
                    &text_file,
                    font_path.as_deref(),
                    &style,
                    &transform,
                    height_ratio,
                    "(w-text_w)/2",
                    "(h-text_h)/2",
                    None,
                );
                let rad = transform.rotation * std::f64::consts::PI / 180.0;
                filter_parts.push(format!(
                    "color=c=black@0.0:s={width}x{height}:r={fps_str}:d={clip_dur_s},format=rgba,{draw_filter},rotate={rad:.6}:ow='rotw({rad:.6})':oh='roth({rad:.6})':fillcolor=0x00000000,setpts=PTS+{start_s}/TB{canvas_label}"
                ));

                let base_label = if current_is_rgba {
                    current_label.clone()
                } else {
                    let conv_label = format!("[vtrgb{idx}]");
                    filter_parts.push(format!("{current_label}format=rgba{conv_label}"));
                    conv_label
                };

                let scale_avg = (transform.scale_x.abs() + transform.scale_y.abs()) / 2.0;
                let line_count = clip.text.lines().count().max(1) as f64;
                let est_text_h = (style.font_size.max(8.0) * height_ratio * scale_avg)
                    * 1.3
                    * line_count;
                let center_y = height as f64 * 0.91 - est_text_h / 2.0 + ty;
                let tail_fmt = if is_last {
                    ",scale=out_range=tv,format=yuv420p"
                } else {
                    ""
                };
                filter_parts.push(format!(
                    "{base_label}{canvas_label}overlay=x='(W-w)/2+({tx:.2})':y='({center_y:.2})-h/2':enable='between(t,{start_s},{end_s})':eof_action=pass:format=rgb{tail_fmt}{out_label}"
                ));
                current_is_rgba = !is_last;
            } else {
                let x_expr = format!("(w-text_w)/2+({tx:.2})");
                let y_expr = format!("h*0.91-text_h+({ty:.2})");
                let enable_expr = format!("between(t,{start_s},{end_s})");
                let draw_filter = build_drawtext_filter(
                    &text_file,
                    font_path.as_deref(),
                    &style,
                    &transform,
                    height_ratio,
                    &x_expr,
                    &y_expr,
                    Some(&enable_expr),
                );
                let tail_fmt = if is_last {
                    if current_is_rgba {
                        ",scale=out_range=tv,format=yuv420p"
                    } else {
                        ",format=yuv420p"
                    }
                } else {
                    ""
                };
                filter_parts.push(format!("{current_label}{draw_filter}{tail_fmt}{out_label}"));
            }

            current_label = out_label;
        }
    }

    // Build audio filtergraph (reuse matching video input slice when unused, otherwise open input).
    let mut audio_seg_labels: Vec<String> = Vec::new();
    for (idx, clip) in audio_clips.iter().enumerate() {
        let clip_path = clip.path.trim().to_string();
        let dur_s = format_sec(clip.duration_ms);
        let clip_dur_sec = clip.duration_ms as f64 / 1000.0;
        let rate = clamp_playback_rate(clip.playback_rate);
        let speed_changed = (rate - 1.0).abs() > 0.001;
        let src_dur_ms = if speed_changed {
            ((clip.duration_ms as f64) * rate).round().max(1.0) as u64
        } else {
            clip.duration_ms
        };
        let src_dur_s = format_sec(src_dur_ms);

        let reusable = video_slices.iter().find(|s| {
            !used_audio_inputs.contains(&s.input_idx)
                && s.path == clip_path
                && s.source_in_ms == clip.source_in_ms
                && s.duration_ms == src_dur_ms
        });

        let in_idx = if let Some(slice) = reusable {
            used_audio_inputs.insert(slice.input_idx);
            slice.input_idx
        } else {
            let allocated = next_input_idx;
            next_input_idx += 1;
            input_args.push("-ss".to_string());
            input_args.push(format_sec(clip.source_in_ms));
            input_args.push("-t".to_string());
            input_args.push(src_dur_s.clone());
            input_args.push("-i".to_string());
            input_args.push(clip_path);
            allocated
        };

        let mut chain = format!(
            "[{in_idx}:a]asetpts=PTS-STARTPTS,atrim=start=0:duration={src_dur_s},asetpts=PTS-STARTPTS"
        );
        if speed_changed {
            for atempo in build_atempo_filters(rate) {
                chain.push(',');
                chain.push_str(&atempo);
            }
            chain.push_str(&format!(",atrim=start=0:duration={dur_s},asetpts=PTS-STARTPTS"));
        }
        chain.push_str(",aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo");

        if let Some(vol_filter) = build_volume_filter(clip.volume, clip.volume_db) {
            chain.push(',');
            chain.push_str(&vol_filter);
        }

        let fade_in = if clip.fade_in_sec.is_finite() && clip.fade_in_sec > 0.001 {
            clip.fade_in_sec.min(clip_dur_sec)
        } else {
            0.0
        };
        let fade_out = if clip.fade_out_sec.is_finite() && clip.fade_out_sec > 0.001 {
            clip.fade_out_sec.min(clip_dur_sec)
        } else {
            0.0
        };
        if fade_in > 0.001 {
            chain.push_str(&format!(",afade=t=in:st=0:d={fade_in:.3}"));
        }
        if fade_out > 0.001 {
            let out_start = (clip_dur_sec - fade_out).max(0.0);
            chain.push_str(&format!(",afade=t=out:st={out_start:.3}:d={fade_out:.3}"));
        }

        if clip.start_ms > 0 {
            chain.push_str(&format!(",adelay={}|{}", clip.start_ms, clip.start_ms));
        }
        let seg_label = format!("[aseg{idx}]");
        chain.push_str(&seg_label);
        filter_parts.push(chain);
        audio_seg_labels.push(seg_label);
    }

    if audio_seg_labels.is_empty() {
        filter_parts.push(format!("anullsrc=r=48000:cl=stereo:d={total_sec}[aout]"));
    } else if audio_seg_labels.len() == 1 {
        let only = &audio_seg_labels[0];
        filter_parts.push(format!(
            "{only}apad=whole_dur={total_sec},atrim=start=0:duration={total_sec},asetpts=PTS-STARTPTS[aout]"
        ));
    } else {
        let joined = audio_seg_labels.join("");
        filter_parts.push(format!(
            "{joined}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur={total_sec},atrim=start=0:duration={total_sec},asetpts=PTS-STARTPTS[aout]",
            audio_seg_labels.len()
        ));
    }

    let filter_complex = filter_parts.join(";");

    let mut args: Vec<String> = vec!["-y".to_string(), "-hide_banner".to_string()];
    args.extend(input_args);
    args.extend([
        "-filter_complex".to_string(),
        filter_complex,
        "-map".to_string(),
        "[vout]".to_string(),
        "-map".to_string(),
        "[aout]".to_string(),
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "medium".to_string(),
        "-crf".to_string(),
        "20".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-color_range".to_string(),
        "tv".to_string(),
        "-r".to_string(),
        fps_str,
        "-c:a".to_string(),
        "aac".to_string(),
        "-b:a".to_string(),
        "192k".to_string(),
        "-ar".to_string(),
        "48000".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-t".to_string(),
        total_sec,
        output_path.to_string_lossy().into_owned(),
    ]);

    Ok((args, total_duration_ms, temp_files))
}

fn export_mp4_sync(request: ExportRequest) -> Result<ExportResult, String> {
    let ffmpeg_path = find_binary("ffmpeg")
        .ok_or_else(|| "ffmpeg が見つかりません".to_string())?;

    if request.width < 2 || request.height < 2 {
        return Err("解像度は 2px 以上で指定してください".to_string());
    }
    if !request.fps.is_finite() || request.fps <= 0.0 || request.fps > 240.0 {
        return Err("フレームレートは 1〜240 fps の範囲で指定してください".to_string());
    }

    // H.264 yuv420p requires even width and height.
    let width = request.width - (request.width % 2);
    let height = request.height - (request.height % 2);
    let output_path = resolve_output_path(&request.output_path)?;

    let (args, duration_ms, temp_files) =
        build_ffmpeg_export_args(&request, &output_path, width, height, request.fps)?;
    let _temp_guard = TempFileGuard(temp_files);

    let mut cmd = new_command(&ffmpeg_path);
    cmd.args(&args);

    let output = cmd
        .output()
        .map_err(|err| format!("ffmpeg の実行に失敗しました: {err}"))?;

    if !output.status.success() {
        let tail = stderr_tail(&output.stderr, 8, 600);
        return Err(format!("FFmpeg 書き出しに失敗しました\n{tail}"));
    }

    Ok(ExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        duration_ms,
        width,
        height,
        fps: request.fps,
    })
}

fn pick_save_path_sync(default_name: String) -> Result<Option<String>, String> {
    let name = if default_name.trim().is_empty() {
        "export.mp4".to_string()
    } else {
        default_name.trim().to_string()
    };

    #[cfg(target_os = "macos")]
    {
        let script = r#"on run argv
  set defaultName to item 1 of argv
  try
    set targetFile to choose file name with prompt "MP4の保存先を選択" default name defaultName
    return POSIX path of targetFile
  on error number -128
    return ""
  end try
end run"#;
        let mut cmd = new_command(Path::new("/usr/bin/osascript"));
        cmd.args(["-e", script, &name]);
        let output = cmd
            .output()
            .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
        if !output.status.success() {
            return Err("保存ダイアログを開けませんでした".to_string());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok(if chosen.is_empty() { None } else { Some(chosen) });
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = new_command(Path::new("powershell"));
        cmd.env("NOIRCUT_DEFAULT_NAME", &name);
        cmd.args([
            "-NoProfile",
            "-STA",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.SaveFileDialog; $d.Filter = 'MP4 Video (*.mp4)|*.mp4'; $d.FileName = $env:NOIRCUT_DEFAULT_NAME; $d.DefaultExt = 'mp4'; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }",
        ]);
        let output = cmd
            .output()
            .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
        if !output.status.success() {
            return Err("保存ダイアログを開けませんでした".to_string());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok(if chosen.is_empty() { None } else { Some(chosen) });
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let initial = resolve_home_dir()
            .map(|h| {
                let desktop = h.join("Desktop");
                if desktop.is_dir() {
                    desktop.join(&name)
                } else {
                    h.join(&name)
                }
            })
            .unwrap_or_else(|| PathBuf::from(&name));
        let initial_str = initial.to_string_lossy().into_owned();

        if let Some(zenity) = find_binary("zenity") {
            let mut cmd = new_command(&zenity);
            cmd.args([
                "--file-selection",
                "--save",
                "--confirm-overwrite",
                "--title=MP4の保存先を選択",
                &format!("--filename={initial_str}"),
                "--file-filter=MP4 video | *.mp4",
            ]);
            let output = cmd
                .output()
                .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() { None } else { Some(chosen) });
            }
            return Ok(None);
        }

        if let Some(kdialog) = find_binary("kdialog") {
            let mut cmd = new_command(&kdialog);
            cmd.args(["--getsavefilename", &initial_str, "*.mp4 | MP4 video"]);
            let output = cmd
                .output()
                .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() { None } else { Some(chosen) });
            }
            return Ok(None);
        }

        Err("保存ダイアログ（zenity / kdialog）が見つかりません。出力パスを直接入力してください".to_string())
    }
}

#[tauri::command]
pub async fn export_mp4(request: ExportRequest) -> Result<ExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || export_mp4_sync(request))
        .await
        .map_err(|err| format!("書き出しタスクが失敗しました: {err}"))?
}

#[tauri::command]
pub async fn pick_save_path(default_name: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || pick_save_path_sync(default_name))
        .await
        .map_err(|err| format!("保存ダイアログ処理が失敗しました: {err}"))?
}

const THUMBNAIL_MAX_WIDTH: u32 = 320;
const THUMBNAIL_SEEK_SEC: &str = "0.5";
const WAVEFORM_SAMPLE_RATE: &str = "2000";
const DEFAULT_WAVEFORM_BUCKETS: usize = 320;
const MIN_WAVEFORM_BUCKETS: usize = 64;
const MAX_WAVEFORM_BUCKETS: usize = 2048;

static TEMP_FILE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn build_cache_key(path: &Path, metadata: &std::fs::Metadata, extra: &str) -> String {
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mtime_nanos = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_size = metadata.len();

    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in [
        file_name.as_bytes(),
        b"\0",
        path.to_string_lossy().as_bytes(),
        b"\0",
        &mtime_nanos.to_le_bytes(),
        &file_size.to_le_bytes(),
        b"\0",
        extra.as_bytes(),
    ] {
        for byte in part {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }

    let safe_stem: String = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect();
    let prefix = if safe_stem.is_empty() {
        "media"
    } else {
        safe_stem.as_str()
    };

    format!("{prefix}-{hash:016x}")
}

fn next_temp_path(dir: &Path, cache_key: &str, ext: &str) -> PathBuf {
    let seq = TEMP_FILE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    dir.join(format!(
        ".tmp-{cache_key}-{}-{seq}.{ext}",
        std::process::id()
    ))
}

fn run_thumbnail_ffmpeg(
    ffmpeg_path: &Path,
    input_path: &Path,
    output_path: &Path,
    seek_sec: Option<&str>,
) -> Result<(), String> {
    let mut cmd = new_command(ffmpeg_path);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if let Some(ss) = seek_sec {
        cmd.args(["-ss", ss]);
    }
    cmd.arg("-i").arg(input_path).args([
        "-frames:v",
        "1",
        "-vf",
        &format!("scale='min({THUMBNAIL_MAX_WIDTH},iw)':-2"),
        "-q:v",
        "4",
        "-f",
        "image2",
    ]);
    cmd.arg(output_path);

    let output = cmd
        .output()
        .map_err(|err| format!("ffmpeg の実行に失敗しました: {err}"))?;

    if !output.status.success() {
        let tail = stderr_tail(&output.stderr, 4, 300);
        return Err(format!("サムネイル生成に失敗しました\n{tail}"));
    }

    let valid = std::fs::metadata(output_path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false);
    if !valid {
        return Err("サムネイル出力が空です".to_string());
    }

    Ok(())
}

fn generate_thumbnail_sync(
    cache_root: PathBuf,
    raw_path: String,
    kind: Option<String>,
) -> Result<String, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("ファイルパスが空です".to_string());
    }

    let path = Path::new(trimmed);
    let metadata = std::fs::metadata(path)
        .map_err(|_| "ファイルが見つかりません".to_string())?;
    if !metadata.is_file() {
        return Err("ファイル以外の項目からはサムネイルを生成できません".to_string());
    }

    let ext = extension_lower(path).unwrap_or_default();
    let kind_norm = kind.as_deref().map(|k| k.trim().to_ascii_lowercase());
    let is_image = match kind_norm.as_deref() {
        Some("image") => true,
        Some("video") => false,
        Some("audio") => return Err("音声ファイルにはサムネイルを生成できません".to_string()),
        _ => {
            if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
                true
            } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
                false
            } else {
                return Err("サムネイル生成に対応していないファイル形式です".to_string());
            }
        }
    };

    let thumb_dir = cache_root.join("thumbnails");
    std::fs::create_dir_all(&thumb_dir)
        .map_err(|err| format!("キャッシュディレクトリの作成に失敗しました: {err}"))?;

    let cache_key = build_cache_key(path, &metadata, "thumb-v1");
    let thumb_path = thumb_dir.join(format!("{cache_key}.jpg"));

    if std::fs::metadata(&thumb_path)
        .map(|m| m.is_file() && m.len() > 0)
        .unwrap_or(false)
    {
        return Ok(thumb_path.to_string_lossy().into_owned());
    }

    let ffmpeg_path = find_binary("ffmpeg")
        .ok_or_else(|| "ffmpeg が見つかりません".to_string())?;
    let tmp_path = next_temp_path(&thumb_dir, &cache_key, "jpg");

    let result = if is_image {
        run_thumbnail_ffmpeg(&ffmpeg_path, path, &tmp_path, None)
    } else {
        run_thumbnail_ffmpeg(&ffmpeg_path, path, &tmp_path, Some(THUMBNAIL_SEEK_SEC))
            .or_else(|_| {
                let _ = std::fs::remove_file(&tmp_path);
                run_thumbnail_ffmpeg(&ffmpeg_path, path, &tmp_path, Some("0"))
            })
    };

    if let Err(err) = result {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = std::fs::rename(&tmp_path, &thumb_path) {
        let _ = std::fs::remove_file(&tmp_path);
        // Handle race where another task already created the exact same cache file.
        if !std::fs::metadata(&thumb_path)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false)
        {
            return Err(format!("サムネイルキャッシュの保存に失敗しました: {err}"));
        }
    }

    Ok(thumb_path.to_string_lossy().into_owned())
}

fn extract_normalized_peaks(pcm_bytes: &[u8], target_buckets: usize) -> Vec<f32> {
    let sample_count = pcm_bytes.len() / 2;
    if sample_count == 0 {
        return Vec::new();
    }

    let bucket_count = sample_count.min(target_buckets.max(1));
    let mut peaks = vec![0.0_f32; bucket_count];
    let mut global_max = 0.0_f32;

    for i in 0..sample_count {
        let offset = i * 2;
        let sample = i16::from_le_bytes([pcm_bytes[offset], pcm_bytes[offset + 1]]);
        let amp = (sample as i32).abs() as f32 / 32768.0;
        let bucket = (i * bucket_count) / sample_count;
        let slot = &mut peaks[bucket];
        if amp > *slot {
            *slot = amp;
        }
        if amp > global_max {
            global_max = amp;
        }
    }

    if global_max > 0.0 {
        for peak in &mut peaks {
            let normalized = (*peak / global_max).clamp(0.0, 1.0);
            *peak = (normalized * 1000.0).round() / 1000.0;
        }
    }

    peaks
}

fn generate_waveform_sync(
    cache_root: PathBuf,
    raw_path: String,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("ファイルパスが空です".to_string());
    }

    let path = Path::new(trimmed);
    let metadata = std::fs::metadata(path)
        .map_err(|_| "ファイルが見つかりません".to_string())?;
    if !metadata.is_file() {
        return Err("ファイル以外の項目からは波形を生成できません".to_string());
    }

    let bucket_count = samples
        .unwrap_or(DEFAULT_WAVEFORM_BUCKETS)
        .clamp(MIN_WAVEFORM_BUCKETS, MAX_WAVEFORM_BUCKETS);

    let waveform_dir = cache_root.join("waveforms");
    std::fs::create_dir_all(&waveform_dir)
        .map_err(|err| format!("キャッシュディレクトリの作成に失敗しました: {err}"))?;

    let cache_key = build_cache_key(path, &metadata, &format!("wave-v1-{bucket_count}"));
    let waveform_path = waveform_dir.join(format!("{cache_key}.json"));

    if let Ok(cached_bytes) = std::fs::read(&waveform_path) {
        if let Ok(cached_peaks) = serde_json::from_slice::<Vec<f32>>(&cached_bytes) {
            return Ok(cached_peaks);
        }
    }

    let ffmpeg_path = find_binary("ffmpeg")
        .ok_or_else(|| "ffmpeg が見つかりません".to_string())?;

    let mut cmd = new_command(&ffmpeg_path);
    cmd.args(["-hide_banner", "-loglevel", "error", "-i"])
        .arg(path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            WAVEFORM_SAMPLE_RATE,
            "-f",
            "s16le",
            "pipe:1",
        ]);

    let output = cmd
        .output()
        .map_err(|err| format!("ffmpeg の実行に失敗しました: {err}"))?;

    if !output.status.success() {
        let tail = stderr_tail(&output.stderr, 4, 300);
        return Err(format!("波形抽出に失敗しました\n{tail}"));
    }

    let peaks = extract_normalized_peaks(&output.stdout, bucket_count);
    let json = serde_json::to_vec(&peaks)
        .map_err(|err| format!("波形データのJSON変換に失敗しました: {err}"))?;

    let tmp_path = next_temp_path(&waveform_dir, &cache_key, "json");
    if let Err(err) = std::fs::write(&tmp_path, &json) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("波形キャッシュの書き込みに失敗しました: {err}"));
    }

    if let Err(err) = std::fs::rename(&tmp_path, &waveform_path) {
        let _ = std::fs::remove_file(&tmp_path);
        if !waveform_path.is_file() {
            return Err(format!("波形キャッシュの保存に失敗しました: {err}"));
        }
    }

    Ok(peaks)
}

#[tauri::command]
pub async fn generate_thumbnail(
    app: tauri::AppHandle,
    path: String,
    kind: Option<String>,
) -> Result<String, String> {
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|err| format!("キャッシュディレクトリを解決できませんでした: {err}"))?;
    tauri::async_runtime::spawn_blocking(move || generate_thumbnail_sync(cache_root, path, kind))
        .await
        .map_err(|err| format!("サムネイル生成タスクが失敗しました: {err}"))?
}

#[tauri::command]
pub async fn generate_waveform(
    app: tauri::AppHandle,
    path: String,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|err| format!("キャッシュディレクトリを解決できませんでした: {err}"))?;
    tauri::async_runtime::spawn_blocking(move || generate_waveform_sync(cache_root, path, samples))
        .await
        .map_err(|err| format!("波形生成タスクが失敗しました: {err}"))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SilenceInterval {
    pub start: f64,
    pub end: f64,
}

fn parse_labeled_f64(line: &str, label: &str) -> Option<f64> {
    let idx = line.find(label)?;
    let rest = line[idx + label.len()..].trim_start();
    let token_end = rest
        .find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E')))
        .unwrap_or(rest.len());
    if token_end == 0 {
        return None;
    }
    let val = rest[..token_end].parse::<f64>().ok()?;
    val.is_finite().then_some(val)
}

fn parse_duration_header_sec(text: &str) -> Option<f64> {
    for line in text.lines() {
        let Some(idx) = line.find("Duration:") else {
            continue;
        };
        let rest = line[idx + "Duration:".len()..].trim_start();
        let token = rest.split([',', ' ']).next().unwrap_or("").trim();
        let mut parts = token.split(':');
        let h: f64 = parts.next()?.parse().ok()?;
        let m: f64 = parts.next()?.parse().ok()?;
        let s: f64 = parts.next()?.parse().ok()?;
        if parts.next().is_some() {
            continue;
        }
        let total = h * 3600.0 + m * 60.0 + s;
        if total.is_finite() && total > 0.0 {
            return Some(total);
        }
    }
    None
}

fn parse_silencedetect_stderr(text: &str) -> Vec<SilenceInterval> {
    let mut intervals = Vec::new();
    let mut current_start: Option<f64> = None;
    let total_duration = parse_duration_header_sec(text);

    for line in text.lines() {
        if let Some(start) = parse_labeled_f64(line, "silence_start:") {
            current_start = Some(start.max(0.0));
        }

        if let Some(end) = parse_labeled_f64(line, "silence_end:") {
            let safe_end = end.max(0.0);
            let start_opt = current_start.take().or_else(|| {
                parse_labeled_f64(line, "silence_duration:")
                    .map(|dur| (safe_end - dur.max(0.0)).max(0.0))
            });
            if let Some(start) = start_opt {
                if safe_end > start {
                    intervals.push(SilenceInterval {
                        start,
                        end: safe_end,
                    });
                }
            }
        }
    }

    if let (Some(start), Some(end)) = (current_start, total_duration) {
        if end > start {
            intervals.push(SilenceInterval { start, end });
        }
    }

    intervals
}

fn detect_silence_sync(
    raw_path: String,
    threshold_db: f64,
    min_duration_sec: f64,
) -> Result<Vec<SilenceInterval>, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("ファイルパスが空です".to_string());
    }

    let path = Path::new(trimmed);
    let metadata =
        std::fs::metadata(path).map_err(|_| "ファイルが見つかりません".to_string())?;
    if !metadata.is_file() {
        return Err("ファイル以外の項目は無音検出できません".to_string());
    }

    let db = if threshold_db.is_finite() {
        threshold_db.clamp(-90.0, 0.0)
    } else {
        -30.0
    };
    let dur = if min_duration_sec.is_finite() {
        min_duration_sec.clamp(0.05, 60.0)
    } else {
        0.5
    };

    let ffmpeg_path =
        find_binary("ffmpeg").ok_or_else(|| "ffmpeg が見つかりません".to_string())?;

    let filter = format!("silencedetect=noise={db:.1}dB:d={dur:.3}");
    let mut cmd = new_command(&ffmpeg_path);
    cmd.args(["-hide_banner", "-i"])
        .arg(path)
        .args(["-vn", "-af", &filter, "-f", "null", "-"]);

    let output = cmd
        .output()
        .map_err(|err| format!("ffmpeg の実行に失敗しました: {err}"))?;

    if !output.status.success() {
        let tail = stderr_tail(&output.stderr, 4, 300);
        return Err(format!("無音検出に失敗しました\n{tail}"));
    }

    let stderr_text = String::from_utf8_lossy(&output.stderr);
    Ok(parse_silencedetect_stderr(&stderr_text))
}

#[tauri::command]
pub async fn detect_silence(
    path: String,
    threshold_db: f64,
    min_duration_sec: f64,
) -> Result<Vec<SilenceInterval>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        detect_silence_sync(path, threshold_db, min_duration_sec)
    })
    .await
    .map_err(|err| format!("無音検出タスクが失敗しました: {err}"))?
}
