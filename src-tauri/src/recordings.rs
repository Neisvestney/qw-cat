use crate::select_new_video_file_command::select_new_video_file_inner;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, async_runtime};
use tauri_plugin_dialog::FilePath;
use walkdir::WalkDir;

const MAX_RECORDINGS: usize = 5;

#[derive(Serialize, Deserialize, Debug, Clone, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub path: String,
    pub modified_at: u64,
    pub thumbnail: Option<String>,
}

fn is_video(path: &Path) -> bool {
    let Some(extension) = path.extension().and_then(|ext| ext.to_str()) else {
        return false;
    };
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "mp4" | "mkv" | "mov" | "webm" | "flv" | "avi" | "m4v" | "ts" | "m2ts" | "mpg" | "mpeg" | "wmv"
    )
}

fn timestamp(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn newest(root: &Path, limit: usize) -> Result<Vec<(SystemTime, String)>, String> {
    let limit = limit.min(MAX_RECORDINGS);
    if limit == 0 {
        return Ok(vec![]);
    }

    let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
    let mut incomplete = false;
    let mut files: Vec<(SystemTime, String)> = Vec::with_capacity(limit + 1);
    for entry in WalkDir::new(root).min_depth(1) {
        let Ok(entry) = entry else {
            incomplete = true;
            continue;
        };
        if !entry.file_type().is_file() || !is_video(entry.path()) {
            continue;
        }
        let Some(path) = entry.path().to_str() else {
            incomplete = true;
            continue;
        };
        let Ok(metadata) = entry.metadata() else {
            incomplete = true;
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            incomplete = true;
            continue;
        };
        let index = files.partition_point(|(time, name)| *time > modified || (*time == modified && name.as_str() < path));
        if index < limit {
            files.insert(index, (modified, path.to_owned()));
            files.truncate(limit);
        }
    }
    if incomplete && files.is_empty() {
        return Err("Could not read the entire recordings folder".into());
    }
    Ok(files)
}

#[tauri::command]
pub async fn get_recordings(limit: usize) -> Result<Vec<Recording>, String> {
    async_runtime::spawn_blocking(move || {
        let root = crate::recording_settings::root()?;
        Ok(newest(&root, limit)?
            .into_iter()
            .map(|(modified, path)| {
                let modified_at = timestamp(modified);
                Recording {
                    thumbnail: crate::thumbnail::cached(&path, modified_at),
                    path,
                    modified_at,
                }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn checked_path(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let root = dunce::canonicalize(root).map_err(|e| e.to_string())?;
    let canonical = dunce::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.is_absolute() || !canonical.starts_with(&root) || !canonical.is_file() || !is_video(&canonical) {
        return Err("Invalid recording path".into());
    }
    Ok(canonical)
}

pub fn validate(path: &str, modified_at: u64) -> Result<(), String> {
    let canonical = checked_path(&crate::recording_settings::root()?, Path::new(path))?;
    let modified = fs::metadata(canonical)
        .and_then(|metadata| metadata.modified())
        .map_err(|e| e.to_string())?;
    if timestamp(modified) != modified_at {
        return Err("Recording has changed".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn open_recording(app_handle: AppHandle, path: String) -> Result<(), String> {
    for attempt in 0..4 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let candidate = path.clone();
        let ready = async_runtime::spawn_blocking(move || {
            let canonical = checked_path(&crate::recording_settings::root()?, Path::new(&candidate))?;
            let video = canonical.to_str().ok_or("Invalid recording path")?;
            Ok::<_, String>(crate::ffprobe::get_video_stream_info(video).map(|_| canonical))
        })
        .await
        .map_err(|e| e.to_string())??;
        if let Some(canonical) = ready {
            return select_new_video_file_inner(Some(FilePath::Path(canonical)), app_handle)
                .await
                .map_err(|e| e.to_string());
        }
    }
    Err("Recording is not ready or contains no video stream".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_limits_recursive_results_and_ignores_non_videos() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let nested = root.join("nested");
        fs::create_dir(&nested).unwrap();
        fs::write(root.join("notes.txt"), "").unwrap();
        for index in 0..6 {
            let file = fs::File::create(nested.join(format!("{index}.MP4"))).unwrap();
            file.set_modified(UNIX_EPOCH + Duration::from_secs(index)).unwrap();
        }
        let files = newest(root, 10).unwrap();
        assert_eq!(files.len(), 5);
        assert!(files[0].1.ends_with("5.MP4"));
        assert!(files[4].1.ends_with("1.MP4"));
        assert_eq!(newest(root, 2).unwrap(), files[..2]);
        assert!(newest(root, 0).unwrap().is_empty());
    }

    #[test]
    fn distinguishes_empty_and_missing_folders() {
        let directory = tempfile::tempdir().unwrap();
        assert!(newest(directory.path(), 5).unwrap().is_empty());
        assert!(newest(&directory.path().join("missing"), 5).is_err());
    }

    #[test]
    fn rejects_parent_traversal_and_non_video_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("recordings");
        fs::create_dir(&root).unwrap();
        fs::write(directory.path().join("outside.mkv"), "").unwrap();
        fs::write(root.join("notes.txt"), "").unwrap();
        fs::write(root.join("video.mkv"), "").unwrap();
        assert!(checked_path(&root, &root.join("../outside.mkv")).is_err());
        assert!(checked_path(&root, &root.join("notes.txt")).is_err());
        assert!(checked_path(&root, &root.join("video.mkv")).is_ok());
    }
}
