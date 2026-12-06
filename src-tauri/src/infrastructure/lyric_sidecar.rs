//! Writes a finished download's lyrics next to the audio file as a ".lrc"
//! sibling, so players outside BiliMusic can pick them up. BiliMusic itself
//! always reads lyrics from the database, so these files are write-only here.

// iOS and HarmonyOS keep downloads inside the app sandbox and only share the
// audio file, so a sibling .lrc would never reach another player; those builds
// skip the sidecar instead of leaving an invisible copy behind.
#![cfg_attr(any(target_os = "ios", target_env = "ohos"), allow(dead_code))]

use super::database::Database;
use super::repositories::downloads::DownloadRepository;
use super::repositories::lyrics::LyricsRepository;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// .../晴天-BV1irysz4E1k-43773659713-HiRes.m4a -> the same stem with ".lrc".
pub fn path_for(audio: &Path) -> PathBuf {
    audio.with_extension("lrc")
}

/// Mirrors raw_text into the sibling. Blank text removes the file so a
/// cleared lyric does not leave a stale copy behind.
pub fn write(audio: &Path, raw_text: &str) -> Result<Option<PathBuf>, String> {
    let path = path_for(audio);
    if raw_text.trim().is_empty() {
        return match std::fs::remove_file(&path) {
            Ok(()) => Ok(None),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("删除同名歌词失败: {error}")),
        };
    }
    std::fs::write(&path, raw_text.as_bytes())
        .map_err(|error| format!("写入同名歌词失败: {error}"))?;
    Ok(Some(path))
}

/// Sync core behind export(): the finished download audio path plus the lyric
/// stored for it. Kept separate so the rule can be tested without an app handle.
#[cfg(test)]
fn export_with(
    connection: &rusqlite::Connection,
    track_id: &str,
) -> Result<Option<PathBuf>, String> {
    let audio = DownloadRepository::existing_file(connection, track_id)
        .map_err(|error| error.to_string())?;
    let Some(audio) = audio else {
        return Ok(None);
    };
    let lyrics = LyricsRepository::get(connection, track_id).map_err(|error| error.to_string())?;
    let Some(lyrics) = lyrics else {
        return Ok(None);
    };
    write(Path::new(&audio), &lyrics.raw_text)
}

/// Best-effort: the download already succeeded, so a missing lyric, a
/// read-only folder or an unsupported container only means no .lrc this time.
pub(crate) async fn export(app: &AppHandle, track_id: &str) {
    #[cfg(any(target_os = "ios", target_env = "ohos"))]
    {
        let _ = (app, track_id);
    }
    #[cfg(not(any(target_os = "ios", target_env = "ohos")))]
    {
        let Some((audio, raw_text)) = lookup(app, track_id) else {
            return;
        };
        let Ok(Ok(Some(path))) =
            tokio::task::spawn_blocking(move || write(&audio, &raw_text)).await
        else {
            return;
        };
        #[cfg(target_os = "android")]
        let _ = tauri_plugin_android_player::save_download_replacing(app, &path).await;
        #[cfg(not(target_os = "android"))]
        let _ = path;
    }
}

/// Runs export() off the caller thread; for commands that cannot await.
pub(crate) fn schedule(app: &AppHandle, track_id: &str) {
    let app = app.clone();
    let track_id = track_id.to_owned();
    tauri::async_runtime::spawn(async move { export(&app, &track_id).await });
}

fn lookup(app: &AppHandle, track_id: &str) -> Option<(PathBuf, String)> {
    let database = app.state::<Database>();
    let connection = database.0.lock().ok()?;
    let audio = DownloadRepository::existing_file(&connection, track_id).ok()??;
    let lyrics = LyricsRepository::get(&connection, track_id).ok()??;
    Some((PathBuf::from(audio), lyrics.raw_text))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::migrations;
    use crate::infrastructure::repositories::lyrics::SaveLyricsInput;

    fn lyrics(raw_text: &str) -> SaveLyricsInput {
        SaveLyricsInput {
            provider: "lrclib".into(),
            provider_lyric_id: "1".into(),
            raw_text: raw_text.into(),
            parsed_json: "[]".into(),
        }
    }

    #[test]
    fn sidecar_keeps_the_audio_stem() {
        let audio = Path::new("/tmp/晴天-BV1irysz4E1k-43773659713-HiRes.m4a");
        assert_eq!(
            path_for(audio),
            Path::new("/tmp/晴天-BV1irysz4E1k-43773659713-HiRes.lrc")
        );
    }

    #[test]
    fn a_completed_download_gets_the_stored_lyric_next_to_it() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        migrations::migrate(&c).unwrap();
        c.execute_batch(
            "INSERT INTO source_items(id,provider,bvid,cid) VALUES('source','bilibili','BV1test12345',42);
             INSERT INTO tracks(id,source_item_id,title,artist,duration_seconds)
             VALUES('bilibili:BV1test12345:42','source','示例歌曲','示例歌手',120);",
        )
        .unwrap();
        let id = "bilibili:BV1test12345:42";
        let audio =
            std::env::temp_dir().join(format!("bilimusic-sidecar-{}.m4a", uuid::Uuid::new_v4()));
        std::fs::write(&audio, b"audio fixture").unwrap();
        DownloadRepository::create(&c, "download", id, audio.to_str().unwrap()).unwrap();
        DownloadRepository::complete(&c, "download", 13).unwrap();
        assert!(export_with(&c, id).unwrap().is_none());

        LyricsRepository::save(&c, id, &lyrics("[00:01.20]离线歌词\n"), false).unwrap();
        let lrc = export_with(&c, id).unwrap().unwrap();
        assert_eq!(lrc, audio.with_extension("lrc"));
        assert_eq!(
            std::fs::read_to_string(&lrc).unwrap(),
            "[00:01.20]离线歌词\n"
        );

        LyricsRepository::save(&c, id, &lyrics("   "), true).unwrap();
        assert!(export_with(&c, id).unwrap().is_none());
        assert!(!lrc.exists());
        assert!(audio.exists());

        std::fs::remove_file(&audio).unwrap();
    }
}
