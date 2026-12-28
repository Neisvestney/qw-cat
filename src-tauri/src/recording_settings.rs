use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;

#[derive(Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSettings {
    enabled: bool,
    folder: Option<String>,
}

fn file() -> Result<PathBuf, String> {
    crate::APP_HANDLE
        .get()
        .unwrap()
        .path()
        .app_config_dir()
        .map(|dir| dir.join("recordings.json"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recording_settings() -> Result<RecordingSettings, String> {
    match std::fs::read(file()?) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(RecordingSettings { enabled: true, folder: None }),
        Err(e) => Err(e.to_string()),
    }
}

pub fn root() -> Result<PathBuf, String> {
    let settings = get_recording_settings()?;
    if !settings.enabled {
        return Err("Recordings disabled".into());
    }
    settings
        .folder
        .map(PathBuf::from)
        .or_else(dirs::video_dir)
        .ok_or_else(|| "Videos folder unavailable".into())
}

#[tauri::command]
pub async fn set_recording_settings(settings: RecordingSettings) -> Result<(), String> {
    let path = file()?;
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<()> {
        if let Some(folder) = &settings.folder {
            let folder = std::path::Path::new(folder);
            if settings.enabled && (!folder.is_absolute() || !folder.is_dir()) {
                anyhow::bail!("Choose an existing recordings folder");
            }
        }
        std::fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(&settings)?)?;
        std::fs::rename(tmp, path)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
