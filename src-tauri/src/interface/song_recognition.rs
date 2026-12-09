use super::account::check_account_session;
use super::error::CommandError;
use crate::infrastructure::database::Database;
use crate::infrastructure::diagnostics::now_ms;
use crate::infrastructure::music_lexicon::{artist_catalog_key, fetch_artist_songs};
use crate::infrastructure::repositories::song_recognition::{
    ArtistSongs, CachedSongRecognition, SongRecognitionRepository, UploaderAffinity,
};
use tauri::State;

#[tauri::command]
pub fn recognition_cache_get(
    database: State<'_, Database>,
    cache_key: String,
    expected_session: String,
) -> Result<Option<CachedSongRecognition>, CommandError> {
    let c = database.0.lock().map_err(CommandError::database)?;
    check_account_session(&c, &expected_session)?;
    SongRecognitionRepository::get(&c, &cache_key).map_err(CommandError::database)
}

#[tauri::command]
pub fn recognition_cache_put(
    database: State<'_, Database>,
    entry: CachedSongRecognition,
    expected_session: String,
) -> Result<(), CommandError> {
    if entry.cache_key.len() > 4096
        || [
            &entry.cache_key,
            &entry.title,
            &entry.artist,
            &entry.source_title,
        ]
        .iter()
        .any(|text| text.trim().is_empty() || text.len() > 4096)
        || !matches!(entry.provider.as_str(), "netease" | "qq" | "bilimusic")
        || entry.confidence != "high"
        || entry.updated_at <= 0
    {
        return Err(CommandError::validation("无效的歌曲识别缓存"));
    }
    let c = database.0.lock().map_err(CommandError::database)?;
    check_account_session(&c, &expected_session)?;
    SongRecognitionRepository::put(&c, &entry).map_err(CommandError::database)
}

#[tauri::command]
pub async fn music_lexicon_artist_songs(
    database: State<'_, Database>,
    artist: String,
    lexicon_version: String,
    expected_session: String,
    allow_network: bool,
) -> Result<Option<ArtistSongs>, CommandError> {
    let artist_key =
        artist_catalog_key(&artist).ok_or_else(|| CommandError::validation("无效的歌手名称"))?;
    if lexicon_version.len() > 64 {
        return Err(CommandError::validation("无效的词库版本"));
    }
    let started_at = now_ms() as i64;
    {
        let c = database.0.lock().map_err(CommandError::database)?;
        check_account_session(&c, &expected_session)?;
        let cached =
            SongRecognitionRepository::artist_songs(&c, &artist_key, &lexicon_version, started_at)
                .map_err(CommandError::database)?;
        if cached.is_some() || !allow_network {
            return Ok(cached);
        }
    }
    let response = fetch_artist_songs(artist.trim())
        .await
        .map_err(CommandError::provider)?;
    let (version, result) = response.unwrap_or((
        lexicon_version,
        ArtistSongs {
            artist,
            songs: vec![],
        },
    ));
    let c = database.0.lock().map_err(CommandError::database)?;
    check_account_session(&c, &expected_session)?;
    SongRecognitionRepository::put_artist_songs(&c, &artist_key, &version, &result, started_at)
        .map_err(CommandError::database)?;
    Ok(Some(result))
}

#[tauri::command]
pub fn recognition_user_artists(
    database: State<'_, Database>,
) -> Result<Vec<String>, CommandError> {
    let c = database.0.lock().map_err(CommandError::database)?;
    SongRecognitionRepository::user_artists(&c).map_err(CommandError::database)
}

#[tauri::command]
pub fn recognition_uploader_affinities(
    database: State<'_, Database>,
    expected_session: String,
) -> Result<Vec<UploaderAffinity>, CommandError> {
    let c = database.0.lock().map_err(CommandError::database)?;
    check_account_session(&c, &expected_session)?;
    SongRecognitionRepository::uploader_affinities(&c).map_err(CommandError::database)
}

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("song-recognition")
        .invoke_handler(tauri::generate_handler![
            recognition_cache_get,
            recognition_cache_put,
            recognition_user_artists,
            recognition_uploader_affinities,
            music_lexicon_artist_songs
        ])
        .build()
}
