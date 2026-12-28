use crate::ffmpeg_path::{ffmpeg_is_installed, ffmpeg_path};
use crate::ffprobe::BackgroundCommand;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;
use tokio::sync::Semaphore;

pub static SLOTS: Semaphore = Semaphore::const_new(2);

pub fn generate_thumbnail(video_path: &str, out_path: &Path, duration: f64) -> anyhow::Result<()> {
    if !ffmpeg_is_installed() {
        anyhow::bail!("ffmpeg is not installed");
    }
    if let Some(dir) = out_path.parent() {
        std::fs::create_dir_all(dir)?;
    }

    // A frame a bit into the video, the first one is often black
    let seek = (duration * 0.1).clamp(0.0, 10.0);

    #[rustfmt::skip]
    let status = Command::new(ffmpeg_path())
        .create_no_window()
        .args([
            "-y",
            "-ss", &format!("{seek:.3}"),
            "-i", video_path,
            "-frames:v", "1",
            "-vf", "scale=320:-2",
            "-q:v", "5",
        ])
        .arg(out_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;

    if !status.success() || !out_path.exists() {
        anyhow::bail!("ffmpeg exited with {status}");
    }
    Ok(())
}

fn cache_path(path: &str, modified_at: u64) -> Option<PathBuf> {
    let mut hash = DefaultHasher::new();
    (path, modified_at, std::fs::metadata(path).ok()?.len()).hash(&mut hash);
    Some(
        crate::APP_HANDLE
            .get()?
            .path()
            .app_cache_dir()
            .ok()?
            .join("recordings")
            .join(format!("{:016x}.jpg", hash.finish())),
    )
}

pub fn cached(path: &str, modified_at: u64) -> Option<String> {
    let bytes = std::fs::read(cache_path(path, modified_at)?).ok()?;
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

fn trim_cache(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension()?.to_str()? != "jpg" || path.file_stem()?.len() != 16 {
                return None;
            }
            Some((entry.metadata().ok()?.modified().ok()?, path))
        })
        .collect();
    if files.len() > 64 {
        files.sort_unstable();
        for (_, path) in files.iter().take(files.len() - 64) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub async fn recording_thumbnail(path: String, modified_at: u64) -> Result<String, String> {
    let permit = SLOTS.acquire().await.unwrap();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        crate::recordings::validate(&path, modified_at)?;
        if let Some(data) = cached(&path, modified_at) {
            return Ok(data);
        }
        let target = cache_path(&path, modified_at).ok_or("Cache unavailable")?;
        let tmp = target.with_extension(format!("{}.jpg", getrandom::u64().map_err(|e| e.to_string())?));
        let result = (|| {
            let duration = crate::ffprobe::get_video_audio_streams_info(&path)
                .ok_or("Recording is not ready")?
                .duration;
            generate_thumbnail(&path, &tmp, duration).map_err(|e| e.to_string())?;
            crate::recordings::validate(&path, modified_at)?;
            std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
            trim_cache(target.parent().unwrap());
            cached(&path, modified_at).ok_or_else(|| "Preview unavailable".to_string())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(tmp);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
