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
    pub track_order: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    #[serde(default)]
    pub video_clips: Vec<ExportClipInput>,
    #[serde(default)]
    pub audio_clips: Vec<ExportClipInput>,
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
) -> Result<(Vec<String>, u64), String> {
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

    if video_clips.is_empty() && audio_clips.is_empty() {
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
    if total_duration_ms == 0 {
        return Err("書き出し尺が 0ms です".to_string());
    }

    let fps_str = format_fps(fps);
    let total_sec = format_sec(total_duration_ms);

    let mut input_args: Vec<String> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut next_input_idx: usize = 0;
    let mut video_slices: Vec<InputSliceKey> = Vec::new();
    let mut used_audio_inputs: std::collections::HashSet<usize> = std::collections::HashSet::new();

    // Build contiguous non-overlapping video timeline segments using trim + concat.
    if video_clips.is_empty() {
        filter_parts.push(format!(
            "color=c=black:s={width}x{height}:r={fps_str}:d={total_sec},setsar=1,format=yuv420p[vout]"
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
                    let seg_kind = if clip.kind.eq_ignore_ascii_case("image") {
                        VideoSegmentKind::Image
                    } else {
                        VideoSegmentKind::Video
                    };
                    let in_idx = next_input_idx;
                    next_input_idx += 1;

                    match seg_kind {
                        VideoSegmentKind::Image => {
                            input_args.push("-loop".to_string());
                            input_args.push("1".to_string());
                            input_args.push("-t".to_string());
                            input_args.push(seg_dur_s.clone());
                            input_args.push("-i".to_string());
                            input_args.push(clip_path);
                        }
                        VideoSegmentKind::Video => {
                            let seg_in_ms = clip
                                .source_in_ms
                                .saturating_add(seg_start.saturating_sub(clip.start_ms));
                            input_args.push("-ss".to_string());
                            input_args.push(format_sec(seg_in_ms));
                            input_args.push("-t".to_string());
                            input_args.push(seg_dur_s.clone());
                            input_args.push("-i".to_string());
                            input_args.push(clip_path.clone());
                            video_slices.push(InputSliceKey {
                                path: clip_path,
                                source_in_ms: seg_in_ms,
                                duration_ms: seg_dur_ms,
                                input_idx: in_idx,
                            });
                        }
                    }

                    filter_parts.push(format!(
                        "[{in_idx}:v]trim=start=0:duration={seg_dur_s},setpts=PTS-STARTPTS,scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black,fps={fps_str},setsar=1,format=yuv420p{seg_label}"
                    ));
                }
            }

            video_seg_labels.push(seg_label);
        }

        if video_seg_labels.len() == 1 {
            let only = &video_seg_labels[0];
            filter_parts.push(format!("{only}null[vout]"));
        } else {
            let joined = video_seg_labels.join("");
            filter_parts.push(format!(
                "{joined}concat=n={}:v=1:a=0[vout]",
                video_seg_labels.len()
            ));
        }
    }

    // Build audio filtergraph (reuse matching video input slice when unused, otherwise open input).
    let mut audio_seg_labels: Vec<String> = Vec::new();
    for (idx, clip) in audio_clips.iter().enumerate() {
        let clip_path = clip.path.trim().to_string();
        let dur_s = format_sec(clip.duration_ms);
        let reusable = video_slices.iter().find(|s| {
            !used_audio_inputs.contains(&s.input_idx)
                && s.path == clip_path
                && s.source_in_ms == clip.source_in_ms
                && s.duration_ms == clip.duration_ms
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
            input_args.push(dur_s.clone());
            input_args.push("-i".to_string());
            input_args.push(clip_path);
            allocated
        };

        let mut chain = format!(
            "[{in_idx}:a]atrim=start=0:duration={dur_s},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
        );
        let vol = if clip.volume.is_finite() && clip.volume >= 0.0 {
            clip.volume.min(4.0)
        } else {
            1.0
        };
        if (vol - 1.0).abs() > 0.001 {
            chain.push_str(&format!(",volume={vol:.3}"));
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

    Ok((args, total_duration_ms))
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

    let (args, duration_ms) =
        build_ffmpeg_export_args(&request, &output_path, width, height, request.fps)?;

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
