use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::ffmpeg::{find_binary, new_command, resolve_home_dir};

pub const SUPPORTED_PROJECT_VERSION: &str = "1.0";
const PROJECT_EXTENSION: &str = ".noircut.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedProject {
    pub path: String,
    pub project: Value,
}

fn expand_user_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("ファイルパスが空です".to_string());
    }

    if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = resolve_home_dir()
            .ok_or_else(|| "ホームディレクトリを解決できませんでした".to_string())?;
        Ok(home.join(rest))
    } else if trimmed == "~" {
        Err("ファイル名を指定してください".to_string())
    } else {
        Ok(PathBuf::from(trimmed))
    }
}

fn ensure_project_extension(path: String) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(PROJECT_EXTENSION) {
        return trimmed.to_string();
    }
    if lower.ends_with(".json") {
        let stem = &trimmed[..trimmed.len() - 5];
        if !stem.is_empty() {
            return format!("{stem}{PROJECT_EXTENSION}");
        }
    }
    format!("{trimmed}{PROJECT_EXTENSION}")
}

fn normalize_default_filename(default_name: &str) -> String {
    let trimmed = default_name.trim();
    let base = if trimmed.is_empty() {
        "untitled"
    } else {
        trimmed
    };
    ensure_project_extension(base.to_string())
}

fn validate_project_value(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "プロジェクトファイルが破損しています（JSONオブジェクトではありません）".to_string())?;

    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| "プロジェクトバージョンが見つかりません".to_string())?;

    if version != SUPPORTED_PROJECT_VERSION {
        return Err(format!(
            "プロジェクトバージョンが一致しません: {version}（対応: {SUPPORTED_PROJECT_VERSION}）"
        ));
    }

    let tracks = obj
        .get("tracks")
        .and_then(Value::as_array)
        .ok_or_else(|| "プロジェクト形式が不正です（tracks が配列ではありません）".to_string())?;

    for (idx, track) in tracks.iter().enumerate() {
        let track_obj = track.as_object().ok_or_else(|| {
            format!("プロジェクト形式が不正です（tracks[{idx}] がオブジェクトではありません）")
        })?;
        if track_obj.get("id").and_then(Value::as_str).is_none()
            || track_obj.get("name").and_then(Value::as_str).is_none()
            || track_obj.get("kind").and_then(Value::as_str).is_none()
        {
            return Err(format!(
                "プロジェクト形式が不正です（tracks[{idx}] の必須項目が不足しています）"
            ));
        }
        if !track_obj.get("clips").is_some_and(Value::is_array) {
            return Err(format!(
                "プロジェクト形式が不正です（tracks[{idx}].clips が配列ではありません）"
            ));
        }
    }

    if let Some(assets) = obj.get("assets") {
        if !assets.is_array() {
            return Err("プロジェクト形式が不正です（assets が配列ではありません）".to_string());
        }
    }

    Ok(())
}

fn temp_file_path_in_same_dir(target: &Path) -> PathBuf {
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    parent.join(format!(".noircut-{pid}-{nanos}.tmp"))
}

fn save_project_sync(path: String, project: Value) -> Result<String, String> {
    validate_project_value(&project)?;

    let target_path = expand_user_path(&path)?;
    if target_path.file_name().is_none() {
        return Err("保存先ファイル名を指定してください".to_string());
    }

    if let Some(parent) = target_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        if !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("保存先フォルダの作成に失敗しました: {err}"))?;
        }
    }

    let bytes = serde_json::to_vec_pretty(&project)
        .map_err(|err| format!("プロジェクトのJSON変換に失敗しました: {err}"))?;

    let temp_path = temp_file_path_in_same_dir(&target_path);
    let write_result = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|err| format!("一時ファイルの作成に失敗しました: {err}"))?;

        file.write_all(&bytes)
            .map_err(|err| format!("一時ファイルへの書き込みに失敗しました: {err}"))?;
        file.write_all(b"\n")
            .map_err(|err| format!("一時ファイルへの書き込みに失敗しました: {err}"))?;
        file.sync_all()
            .map_err(|err| format!("ファイルの同期に失敗しました: {err}"))?;
        drop(file);

        std::fs::rename(&temp_path, &target_path)
            .map_err(|err| format!("ファイルの置き換えに失敗しました: {err}"))?;

        Ok(())
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&temp_path);
    }
    write_result?;

    Ok(target_path.to_string_lossy().into_owned())
}

fn load_project_sync(path: String) -> Result<LoadedProject, String> {
    let target_path = expand_user_path(&path)?;
    let contents = std::fs::read_to_string(&target_path)
        .map_err(|err| format!("プロジェクトファイルを読み込めませんでした: {err}"))?;

    let project: Value = serde_json::from_str(&contents)
        .map_err(|err| format!("JSONが破損しています: {err}"))?;

    validate_project_value(&project)?;

    Ok(LoadedProject {
        path: target_path.to_string_lossy().into_owned(),
        project,
    })
}

fn pick_project_save_path_sync(default_name: String) -> Result<Option<String>, String> {
    let name = normalize_default_filename(&default_name);

    #[cfg(target_os = "macos")]
    {
        let script = r#"on run argv
  set defaultName to item 1 of argv
  try
    set targetFile to choose file name with prompt "プロジェクトの保存先を選択" default name defaultName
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
        return Ok(if chosen.is_empty() {
            None
        } else {
            Some(ensure_project_extension(chosen))
        });
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = new_command(Path::new("powershell"));
        cmd.env("NOIRCUT_DEFAULT_NAME", &name);
        cmd.args([
            "-NoProfile",
            "-STA",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.SaveFileDialog; $d.Title = 'プロジェクトの保存先を選択'; $d.Filter = 'NoirCut Project (*.noircut.json)|*.noircut.json|JSON (*.json)|*.json'; $d.FileName = $env:NOIRCUT_DEFAULT_NAME; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }",
        ]);
        let output = cmd
            .output()
            .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
        if !output.status.success() {
            return Err("保存ダイアログを開けませんでした".to_string());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok(if chosen.is_empty() {
            None
        } else {
            Some(ensure_project_extension(chosen))
        });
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
                "--title=プロジェクトの保存先を選択",
                &format!("--filename={initial_str}"),
                "--file-filter=NoirCut project | *.noircut.json *.json",
            ]);
            let output = cmd
                .output()
                .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() {
                    None
                } else {
                    Some(ensure_project_extension(chosen))
                });
            }
            return Ok(None);
        }

        if let Some(kdialog) = find_binary("kdialog") {
            let mut cmd = new_command(&kdialog);
            cmd.args([
                "--getsavefilename",
                &initial_str,
                "*.noircut.json *.json | NoirCut project",
            ]);
            let output = cmd
                .output()
                .map_err(|err| format!("保存ダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() {
                    None
                } else {
                    Some(ensure_project_extension(chosen))
                });
            }
            return Ok(None);
        }

        Err("保存ダイアログ（zenity / kdialog）が見つかりません".to_string())
    }
}

fn pick_project_open_path_sync() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"try
  set targetFile to choose file with prompt "プロジェクトを開く" of type {"public.json", "json"}
  return POSIX path of targetFile
on error number -128
  return ""
end try"#;
        let mut cmd = new_command(Path::new("/usr/bin/osascript"));
        cmd.args(["-e", script]);
        let output = cmd
            .output()
            .map_err(|err| format!("ファイルダイアログの起動に失敗しました: {err}"))?;
        if !output.status.success() {
            return Err("ファイルダイアログを開けませんでした".to_string());
        }
        let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
        return Ok(if chosen.is_empty() { None } else { Some(chosen) });
    }

    #[cfg(target_os = "windows")]
    {
        let mut cmd = new_command(Path::new("powershell"));
        cmd.args([
            "-NoProfile",
            "-STA",
            "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Title = 'プロジェクトを開く'; $d.Filter = 'NoirCut Project (*.noircut.json)|*.noircut.json|JSON (*.json)|*.json|All Files (*.*)|*.*'; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.FileName) }",
        ]);
        let output = cmd
            .output()
            .map_err(|err| format!("ファイルダイアログの起動に失敗しました: {err}"))?;
        if !output.status.success() {
            return Err("ファイルダイアログを開けませんでした".to_string());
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
                    desktop
                } else {
                    h
                }
            })
            .unwrap_or_else(|| PathBuf::from("."));
        let initial_str = format!("{}/", initial.to_string_lossy().trim_end_matches('/'));

        if let Some(zenity) = find_binary("zenity") {
            let mut cmd = new_command(&zenity);
            cmd.args([
                "--file-selection",
                "--title=プロジェクトを開く",
                &format!("--filename={initial_str}"),
                "--file-filter=NoirCut project | *.noircut.json *.json",
                "--file-filter=All files | *",
            ]);
            let output = cmd
                .output()
                .map_err(|err| format!("ファイルダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() { None } else { Some(chosen) });
            }
            return Ok(None);
        }

        if let Some(kdialog) = find_binary("kdialog") {
            let mut cmd = new_command(&kdialog);
            cmd.args([
                "--getopenfilename",
                &initial_str,
                "*.noircut.json *.json | NoirCut project",
            ]);
            let output = cmd
                .output()
                .map_err(|err| format!("ファイルダイアログの起動に失敗しました: {err}"))?;
            if output.status.success() {
                let chosen = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return Ok(if chosen.is_empty() { None } else { Some(chosen) });
            }
            return Ok(None);
        }

        Err("ファイルダイアログ（zenity / kdialog）が見つかりません".to_string())
    }
}

#[tauri::command]
pub async fn save_project(path: String, project: Value) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_project_sync(path, project))
        .await
        .map_err(|err| format!("保存処理が失敗しました: {err}"))?
}

#[tauri::command]
pub async fn load_project(path: String) -> Result<LoadedProject, String> {
    tauri::async_runtime::spawn_blocking(move || load_project_sync(path))
        .await
        .map_err(|err| format!("読み込み処理が失敗しました: {err}"))?
}

#[tauri::command]
pub async fn pick_project_save_path(default_name: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || pick_project_save_path_sync(default_name))
        .await
        .map_err(|err| format!("保存ダイアログ処理が失敗しました: {err}"))?
}

#[tauri::command]
pub async fn pick_project_open_path() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(pick_project_open_path_sync)
        .await
        .map_err(|err| format!("ファイルダイアログ処理が失敗しました: {err}"))?
}
