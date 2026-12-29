use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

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

fn find_binary(name: &str) -> Option<PathBuf> {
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

fn new_command(path: &Path) -> Command {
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
