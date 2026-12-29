use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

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

fn read_version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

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
