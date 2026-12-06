use super::error::CommandError;
use crate::infrastructure::database::Database;
use crate::infrastructure::providers::bilibili::{BilibiliProvider, valid_bvid};
use crate::infrastructure::repositories::downloads::{
    DownloadRecord, DownloadRepository, RemoveDownloadError,
};
use crate::infrastructure::repositories::library::{LibraryRepository, TrackRecord};
use crate::infrastructure::repositories::loudness::LoudnessRepository;
use tauri::State;
use tokio::io::AsyncWriteExt;

#[tauri::command]
pub async fn downloads_list(
    database: State<'_, Database>,
) -> Result<Vec<DownloadRecord>, CommandError> {
    let mut records = {
        let connection = database.0.lock().map_err(CommandError::database)?;
        DownloadRepository::list_with_tracks(&connection).map_err(CommandError::database)?
    };
    tokio::task::spawn_blocking(move || {
        for record in &mut records {
            record.check_file();
        }
        records
    })
    .await
    .map_err(CommandError::database)
}

#[derive(serde::Serialize)]
struct DownloadRemovalFailure {
    id: String,
    message: String,
}

#[derive(serde::Serialize)]
pub struct DownloadRemovalResult {
    failed: Vec<DownloadRemovalFailure>,
}

#[tauri::command]
pub async fn download_remove_many(
    proxy: State<'_, crate::infrastructure::media_proxy::MediaProxy>,
    database: State<'_, Database>,
    download_ids: Vec<String>,
    expected_account_session: String,
) -> Result<DownloadRemovalResult, CommandError> {
    let connection = database.0.lock().map_err(CommandError::database)?;
    super::account::check_account_session(&connection, &expected_account_session)?;
    let result = remove_downloads(&connection, download_ids);
    let _ = crate::infrastructure::offline_subtitles::prune(
        &connection,
        proxy.cache().ok().map(|cache| cache.as_ref()),
    );
    Ok(result)
}

fn remove_downloads(connection: &rusqlite::Connection, ids: Vec<String>) -> DownloadRemovalResult {
    let mut seen = std::collections::HashSet::new();
    let failed = ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .filter_map(|id| {
            let message = match DownloadRepository::remove(connection, &id).err()? {
                RemoveDownloadError::Database(error) => error.to_string(),
                RemoveDownloadError::InProgress => "文件正在下载，请完成后再删除".into(),
                RemoveDownloadError::FileUnavailable => {
                    "无法删除下载文件，请确认文件未被占用并重试".into()
                }
            };
            Some(DownloadRemovalFailure { id, message })
        })
        .collect();
    DownloadRemovalResult { failed }
}

#[tauri::command]
pub fn mobile_download_directory(app: tauri::AppHandle) -> Result<String, CommandError> {
    use tauri::Manager;
    let directory = app
        .path()
        .app_data_dir()
        .map_err(CommandError::database)?
        .join("downloads");
    std::fs::create_dir_all(&directory).map_err(CommandError::database)?;
    Ok(directory.to_string_lossy().into_owned())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn android_download_destination(
    app: tauri::AppHandle,
    action: String,
) -> Result<serde_json::Value, CommandError> {
    tauri_plugin_android_player::download_destination(&app, &action)
        .await
        .map_err(CommandError::provider)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub async fn mobile_export_download(
    app: tauri::AppHandle,
    database: State<'_, Database>,
    download_ids: Vec<String>,
    expected_account_session: String,
) -> Result<(), CommandError> {
    use tauri::Manager;
    let directory = app
        .path()
        .app_data_dir()
        .map_err(CommandError::database)?
        .join("downloads")
        .canonicalize()
        .map_err(CommandError::database)?;
    let paths = {
        let connection = database.0.lock().map_err(CommandError::database)?;
        super::account::check_account_session(&connection, &expected_account_session)?;
        download_export_paths(&connection, &directory, &download_ids)?
    };
    #[cfg(target_os = "ios")]
    return tauri_plugin_ios_player::export_download(&app, &paths)
        .await
        .map_err(CommandError::database);
    #[cfg(target_os = "android")]
    {
        for path in paths {
            {
                let connection = database.0.lock().map_err(CommandError::database)?;
                super::account::check_account_session(&connection, &expected_account_session)?;
            }
            tauri_plugin_android_player::save_download_replacing(&app, &path)
                .await
                .map_err(CommandError::provider)?;
        }
        Ok(())
    }
}

#[cfg(any(target_os = "android", target_os = "ios", test))]
fn download_export_paths(
    connection: &rusqlite::Connection,
    directory: &std::path::Path,
    ids: &[String],
) -> Result<Vec<std::path::PathBuf>, CommandError> {
    use rusqlite::OptionalExtension;
    let mut paths = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut query = connection
        .prepare_cached("SELECT target_path FROM downloads WHERE id=?1 AND status='completed'")
        .map_err(CommandError::database)?;
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let target: String = query
            .query_row([id], |row| row.get(0))
            .optional()
            .map_err(CommandError::database)?
            .ok_or_else(|| CommandError::validation("找不到已下载的歌曲"))?;
        let path = std::path::PathBuf::from(target)
            .canonicalize()
            .map_err(CommandError::database)?;
        if !path.starts_with(directory) || !path.is_file() {
            return Err(CommandError::validation("下载文件不可用"));
        }
        paths.push(path);
    }
    if paths.is_empty() {
        return Err(CommandError::validation("请选择要导出的下载"));
    }
    Ok(paths)
}

/// Arguments for [`download_track_v2`].
///
/// Tauri deserializes command arguments one by one, so a parameter object is
/// the only way to keep this command readable without an arity suppression.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTrackRequest {
    pub expected_account_session: String,
    pub track_id: String,
    pub bvid: String,
    pub cid: i64,
    pub title: String,
    pub target_directory: String,
    pub skip_existing: Option<bool>,
    pub audio_id: Option<u32>,
    pub export_format: Option<String>,
}

#[tauri::command]
pub async fn download_track_v2(
    app: tauri::AppHandle,
    database: State<'_, Database>,
    provider: State<'_, BilibiliProvider>,
    request: DownloadTrackRequest,
) -> Result<bool, CommandError> {
    let DownloadTrackRequest {
        expected_account_session,
        track_id,
        bvid,
        cid,
        title,
        target_directory,
        skip_existing,
        audio_id,
        export_format,
    } = request;
    use crate::infrastructure::diagnostics::{Area, Outcome, Step, Trace};
    let expected_profile = {
        let connection = database
            .0
            .lock()
            .map_err(|_| CommandError::database("数据库正忙"))?;
        super::account::check_account_session(&connection, &expected_account_session)?;
        crate::interface::media::profile(&database)
    };
    let mut trace = Trace::for_profile(&app, expected_profile.clone(), Area::Download);
    trace.event.bvid = Some(bvid.clone());
    trace.event.cid = u64::try_from(cid).ok();
    trace.event.requested_quality = audio_id;
    let mut stage = Step::Destination;
    trace.emit(stage, Outcome::Started, None);
    let operation = async {
    if !valid_bvid(&bvid) || cid <= 0 || track_id != format!("bilibili:{bvid}:{cid}") {
        return Err(CommandError::validation("无效的下载歌曲标识"));
    }
    let directory = std::path::PathBuf::from(target_directory)
        .canonicalize()
        .map_err(|_| CommandError::validation("下载目录不存在或不可访问"))?;
    if !directory.is_dir() {
        return Err(CommandError::validation("下载位置不是目录"));
    }
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        use tauri::Manager;
        let allowed = app
            .path()
            .app_data_dir()
            .map_err(CommandError::database)?
            .join("downloads")
            .canonicalize()
            .map_err(CommandError::database)?;
        if directory != allowed {
            return Err(CommandError::validation("移动端下载仅写入应用私有目录"));
        }
    }
    #[cfg(target_os = "android")]
    if !tauri_plugin_android_player::download_destination(&app, "status")
        .await
        .map_err(CommandError::provider)?
        .get("available")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err(CommandError::validation("请先选择或重新授权下载目录"));
    }

    let requested_audio = audio_id.unwrap_or(0);
    if requested_audio > 40000 {
        return Err(CommandError::validation("不支持的下载音质"));
    }
    let export_format = export_format.as_deref().unwrap_or("auto");
    if !["auto", "original", "flac"].contains(&export_format) {
        return Err(CommandError::validation("不支持的下载格式"));
    }
    // The record doubles as the source for the embedded tag written after the
    // transfer, so it is read once here with the existing checks.
    let (existing_file, track) = {
        let connection = database
            .0
            .lock()
            .map_err(|_| CommandError::database("数据库正忙"))?;
        super::account::check_account_session(&connection, &expected_account_session)?;
        let track = LibraryRepository::get(&connection, &track_id)
            .map_err(CommandError::database)?
            .ok_or_else(|| CommandError::validation("请先播放歌曲再下载"))?;
        let active: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM downloads WHERE track_id=?1 AND status IN ('queued','downloading'))", [&track_id], |row| row.get(0)).map_err(CommandError::database)?;
        if active {
            return Err(CommandError::validation("这首歌曲正在下载中"));
        }
        let existing = if skip_existing.unwrap_or(false) {
            DownloadRepository::existing_file(&connection, &track_id)
                .map_err(CommandError::database)?
        } else {
            None
        };
        (existing, track)
    };
    #[cfg(not(target_os = "android"))]
    if existing_file.is_some() {
        return Ok(false);
    }
    #[cfg(target_os = "android")]
    if let Some(path) = existing_file.as_deref().map(std::path::Path::new)
        .filter(|path| path.parent() == Some(directory.as_path()))
    {
        trace.emit(stage, Outcome::Succeeded, None);
        stage = Step::Export;
        trace.emit(stage, Outcome::Started, None);
        let saved = tauri_plugin_android_player::restore_download(&app, path)
            .await
            .map_err(CommandError::provider)?;
        let connection = database.0.lock().map_err(CommandError::database)?;
        super::account::check_account_session(&connection, &expected_account_session)?;
        return Ok(saved);
    }
    trace.emit(stage, Outcome::Succeeded, None);
    stage = Step::Source;
    trace.emit(stage, Outcome::Started, None);
    let source = provider
        .playback_source_with_quality(&bvid, cid, requested_audio)
        .await
        .map_err(CommandError::bilibili)?;
    let format = download_media_format(&source, requested_audio, export_format)?;
    let loudness = provider.cached_loudness(&bvid, cid).await;
    trace.event.actual_quality = Some(source.quality_id);
    trace.event.codec = Some(source.codecs.clone());
    let target = directory.join(download_filename(&title, &bvid, cid, &format.quality_tag, format.extension));
    let download_id = uuid::Uuid::new_v4().to_string();
    let temporary = directory.join(format!(".download-{download_id}.part"));
    let converted = directory.join(format!(".download-{download_id}.flac.part"));
    {
        let connection = database
            .0
            .lock()
            .map_err(|_| CommandError::database("数据库正忙"))?;
        super::account::check_account_session(&connection, &expected_account_session)?;
        let active: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM downloads WHERE track_id=?1 AND status IN ('queued','downloading'))", [&track_id], |row| row.get(0)).map_err(CommandError::database)?;
        if active {
            return Err(CommandError::validation("这首歌曲正在下载中"));
        }
        DownloadRepository::create(
            &connection,
            &download_id,
            &track_id,
            &target.to_string_lossy(),
        )
        .map_err(CommandError::database)?;
    }
    trace.emit(stage, Outcome::Succeeded, None);
    stage = Step::Transfer;
    trace.emit(stage, Outcome::Started, None);
    let result: Result<i64, Box<dyn std::error::Error + Send + Sync>> = async {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(600))
            .user_agent("Mozilla/5.0 Resonance/0.1")
            .build()?;
        let urls = std::iter::once(source.audio_url)
            .chain(source.backup_urls)
            .collect::<Vec<_>>();
        let (mut response, _) =
            crate::infrastructure::media_proxy::fetch_upstream(&client, &urls, None)
                .await
                .map_err(std::io::Error::other)?;
        trace.event.http = Some(response.status().as_u16());
        let total = response.content_length().map(|value| value as i64);
        if let Ok(connection) = database.0.lock()
            && super::account::check_account_session(&connection, &expected_account_session).is_ok()
        {
            let _ = DownloadRepository::progress(&connection, &download_id, 0, total);
        }
        let mut file = tokio::fs::File::create(&temporary).await?;
        let mut received = 0_i64;
        let mut last_reported = 0_i64;
        while let Some(chunk) = response.chunk().await.map_err(reqwest::Error::without_url)? {
            file.write_all(&chunk).await?;
            received += chunk.len() as i64;
            if received - last_reported >= 512 * 1024 {
                if let Ok(connection) = database.0.lock()
                    && super::account::check_account_session(&connection, &expected_account_session).is_ok()
                {
                    let _ =
                        DownloadRepository::progress(&connection, &download_id, received, total);
                }
                last_reported = received;
            }
        }
        if received == 0 || total.is_some_and(|total| received != total) {
            return Err(std::io::Error::other("音频下载不完整，请重新下载").into());
        }
        file.flush().await?;
        drop(file);
        trace.event.bytes = Some(received as u64);
        if format.extract_flac {
            trace.emit(stage, Outcome::Succeeded, None);
            stage = Step::Convert;
            trace.emit(stage, Outcome::Started, None);
            let input = temporary.clone();
            let output = converted.clone();
            received = tokio::task::spawn_blocking(move || {
                crate::infrastructure::flac_export::export(&input, &output)
            })
            .await?? as i64;
            write_download_tags(&converted, &format, &track, &title, &bvid, cid).await;
            tokio::fs::rename(&converted, &target).await?;
            let _ = tokio::fs::remove_file(&temporary).await;
        } else {
            write_download_tags(&temporary, &format, &track, &title, &bvid, cid).await;
            tokio::fs::rename(&temporary, &target).await?;
        }
        // Tags change the file size, so the recorded size comes from the file on
        // disk rather than from the transferred byte count.
        received = tokio::fs::metadata(&target)
            .await
            .map_or(received, |metadata| metadata.len() as i64);
        #[cfg(target_os = "android")]
        {
            trace.emit(stage, Outcome::Succeeded, None);
            stage = Step::Export;
            trace.emit(stage, Outcome::Started, None);
            tauri_plugin_android_player::save_download_replacing(&app, &target)
                .await
                .map_err(std::io::Error::other)?;
        }
        Ok(received)
    }
    .await;
    match result {
        Ok(received) => {
            trace.emit(stage, Outcome::Succeeded, None);
            stage = Step::Database;
            trace.emit(stage, Outcome::Started, None);
            let connection = database
                .0
                .lock()
                .map_err(|_| CommandError::database("数据库正忙"))?;
            super::account::check_account_session(&connection, &expected_account_session)?;
            DownloadRepository::complete(&connection, &download_id, received)
                .map_err(CommandError::database)?;
            if let Some(descriptor) = loudness.as_ref() {
                let _ = LoudnessRepository::save_for_session(
                    &connection,
                    &expected_account_session,
                    descriptor,
                );
            }
            Ok(true)
        }
        Err(error) => {
            let _ = tokio::fs::remove_file(&temporary).await;
            let _ = tokio::fs::remove_file(&converted).await;
            if let Ok(connection) = database.0.lock()
                && super::account::check_account_session(&connection, &expected_account_session).is_ok()
            {
                let _ = DownloadRepository::fail(&connection, &download_id, &error.to_string());
            }
            Err(CommandError::provider(format!("下载失败: {error}")))
        }
    }
    }.await;
    if operation.is_ok() {
        crate::infrastructure::offline_media::schedule(
            &app,
            track_id.clone(),
            bvid,
            cid,
            expected_account_session,
            None,
        );
        crate::infrastructure::lyric_sidecar::export(&app, &track_id).await;
    }
    match &operation {
        Ok(true) => trace.emit(stage, Outcome::Succeeded, None),
        Ok(false) => trace.emit(stage, Outcome::Skipped, None),
        Err(error) => trace.emit(
            stage,
            Outcome::Failed,
            Some(match (stage, error.code) {
                (Step::Destination, "invalid_input") => "permission_denied",
                (Step::Convert, _) => "convert_failed",
                (Step::Export, _) => "export_failed",
                (Step::Transfer, _) => "transfer_failed",
                (_, code) => code,
            }),
        ),
    }
    operation
}

/// Deprecated flat-argument form of [`download_track_v2`], kept for plugin and
/// older frontend builds. New callers must use the `_v2` command.
#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "deprecated flat IPC shim; use download_track_v2"
)]
pub async fn download_track(
    app: tauri::AppHandle,
    database: State<'_, Database>,
    provider: State<'_, BilibiliProvider>,
    expected_account_session: String,
    track_id: String,
    bvid: String,
    cid: i64,
    title: String,
    target_directory: String,
    skip_existing: Option<bool>,
    audio_id: Option<u32>,
    export_format: Option<String>,
) -> Result<bool, CommandError> {
    eprintln!(
        "[deprecated] download_track is deprecated; use download_track_v2 with a request object"
    );
    download_track_v2(
        app,
        database,
        provider,
        DownloadTrackRequest {
            expected_account_session,
            track_id,
            bvid,
            cid,
            title,
            target_directory,
            skip_existing,
            audio_id,
            export_format,
        },
    )
    .await
}

/// Writes the embedded tag while the file still has its temporary name.
///
/// Tagging is best effort: the caller keeps the download when this fails, and
/// containers without a portable tag are skipped by `audio_tags`.
async fn write_download_tags(
    path: &std::path::Path,
    format: &DownloadMediaFormat,
    track: &TrackRecord,
    title: &str,
    bvid: &str,
    cid: i64,
) {
    if format.embedded_flac || !crate::infrastructure::audio_tags::supported(format.extension) {
        return;
    }
    let cover = download_cover(track.cover_url.as_deref()).await;
    let tags = crate::infrastructure::audio_tags::TrackTags {
        title: title.to_owned(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        comment: Some(format!("BiliMusic · {bvid} · cid {cid}")),
        cover: cover.map(|data| crate::infrastructure::audio_tags::Cover { data }),
    };
    let path = path.to_path_buf();
    let extension = format.extension;
    let _ = tokio::task::spawn_blocking(move || {
        crate::infrastructure::audio_tags::write(&path, extension, &tags)
    })
    .await;
}

// Covers are optional decoration, so a slow or oversized image must not delay
// the download: both the request and the accepted bytes are capped.
const COVER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
const COVER_LIMIT: usize = 2 * 1024 * 1024;

async fn download_cover(url: Option<&str>) -> Option<Vec<u8>> {
    let client = reqwest::Client::builder()
        .timeout(COVER_TIMEOUT)
        .build()
        .ok()?;
    let mut response = client
        .get(url?)
        .header(reqwest::header::REFERER, "https://www.bilibili.com")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let image = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("image/"));
    if !image {
        return None;
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if data.len() + chunk.len() > COVER_LIMIT {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    (!data.is_empty()).then_some(data)
}

struct DownloadMediaFormat {
    extension: &'static str,
    quality_tag: String,
    extract_flac: bool,
    /// FLAC kept inside an MP4 container. Rewriting that tag is not safe, so the
    /// download is left untagged instead of risking a damaged file.
    embedded_flac: bool,
}

fn download_media_format(
    source: &crate::infrastructure::providers::bilibili::PlaybackSource,
    requested_audio: u32,
    export_format: &str,
) -> Result<DownloadMediaFormat, CommandError> {
    if requested_audio != 0 && source.quality_id != requested_audio {
        return Err(CommandError::validation(
            "当前视频或账号无法获取所选音质，请重新选择",
        ));
    }
    let lossless = source.codecs.eq_ignore_ascii_case("flac");
    if export_format == "flac" && !lossless {
        return Err(CommandError::validation(
            "当前音源没有可用的无损音轨，请选择 AAC 或其他视频",
        ));
    }
    let original_extension = audio_download_extension(&source.mime_type, &source.codecs)
        .ok_or_else(|| CommandError::validation("这个音频格式暂不支持下载"))?;
    let extract_flac = lossless && original_extension == "m4a" && export_format != "original";
    let quality_tag = if original_extension == "mp4" {
        "Original".to_owned()
    } else if lossless {
        "HiRes".to_owned()
    } else {
        format!("AAC-{}k", (source.bandwidth + 500) / 1000)
    };
    Ok(DownloadMediaFormat {
        extension: if extract_flac {
            "flac"
        } else {
            original_extension
        },
        embedded_flac: lossless && original_extension == "m4a" && !extract_flac,
        quality_tag,
        extract_flac,
    })
}

// Preserve the source container. Bilibili Hi-Res is usually FLAC inside MP4:
// renaming those bytes to .flac or .mp3 does not convert the audio.
fn audio_download_extension(mime: &str, codecs: &str) -> Option<&'static str> {
    match mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "audio/mp4" | "application/mp4" => Some("m4a"),
        "video/mp4" => Some("mp4"),
        "audio/flac" | "audio/x-flac" => Some("flac"),
        "audio/aac" | "audio/x-aac" => Some("aac"),
        "audio/mpeg" => Some("mp3"),
        "" if codecs.starts_with("mp4a") || codecs.eq_ignore_ascii_case("flac") => Some("m4a"),
        _ => None,
    }
}

// Leave room within the 255-byte limit for Android MediaStore's pending prefix.
const MAX_DOWNLOAD_FILENAME_BYTES: usize = 235;

fn download_filename(
    title: &str,
    bvid: &str,
    cid: i64,
    quality_tag: &str,
    extension: &str,
) -> String {
    let suffix = format!("-{bvid}-{cid}-{quality_tag}.{extension}");
    let title = safe_filename(title, MAX_DOWNLOAD_FILENAME_BYTES - suffix.len());
    format!("{title}{suffix}")
}

fn safe_filename(title: &str, max_bytes: usize) -> String {
    let mut value = String::new();
    for character in title
        .chars()
        .filter(|character| {
            !matches!(
                character,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            ) && !character.is_control()
        })
        .take(80)
    {
        if value.len() + character.len_utf8() > max_bytes {
            break;
        }
        value.push(character);
    }
    let value = value.trim().trim_matches('.');
    if value.is_empty() {
        "未命名歌曲".into()
    } else {
        value.into()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn removing_all_downloads_leaves_only_active_and_reports_its_id_once() {
        use super::{DownloadRepository, remove_downloads};
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        crate::infrastructure::migrations::migrate(&connection).unwrap();
        connection.execute_batch("INSERT INTO source_items(id,provider,bvid,cid) VALUES ('source','bilibili','BVTEST00001',1); INSERT INTO tracks(id,source_item_id,title) VALUES ('track','source','歌曲');").unwrap();
        let path =
            std::env::temp_dir().join(format!("bilimusic-test-{}.m4a", uuid::Uuid::new_v4()));
        let missing = path.with_extension("missing");
        let active = path.with_extension("part");
        std::fs::write(&path, b"fixture").unwrap();
        for (id, target) in [
            ("saved", &path),
            ("failed", &missing),
            ("active", &active),
            ("missing", &missing),
        ] {
            DownloadRepository::create(&connection, id, "track", target.to_str().unwrap()).unwrap();
        }
        DownloadRepository::complete(&connection, "saved", 7).unwrap();
        DownloadRepository::complete(&connection, "missing", 7).unwrap();
        DownloadRepository::fail(&connection, "failed", "fixture").unwrap();

        let result = remove_downloads(
            &connection,
            ["active", "saved", "missing", "failed", "active"]
                .into_iter()
                .map(String::from)
                .collect(),
        );
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].id, "active");
        assert!(!path.exists());
        let records = DownloadRepository::list(&connection).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "active");
    }

    #[test]
    fn download_extension_preserves_the_container_even_for_lossless_audio() {
        assert_eq!(
            super::audio_download_extension("audio/mp4", "fLaC"),
            Some("m4a")
        );
        assert_eq!(
            super::audio_download_extension("audio/mp4; codecs=mp4a.40.2", "mp4a.40.2"),
            Some("m4a")
        );
        assert_eq!(
            super::audio_download_extension("audio/flac", "flac"),
            Some("flac")
        );
        assert_eq!(
            super::audio_download_extension("audio/aac", "mp4a.40.2"),
            Some("aac")
        );
        assert_eq!(
            super::audio_download_extension("text/html", "mp4a.40.2"),
            None
        );
    }
    #[test]
    fn filename_removes_cross_platform_reserved_characters() {
        assert_eq!(super::safe_filename("a/b:c*?\"<>|", 80), "abc");
        assert_eq!(super::safe_filename("...", 80), "未命名歌曲");
    }

    #[test]
    fn downloads_keep_progressive_mp4_and_reject_unavailable_explicit_quality() {
        use super::{download_filename, download_media_format};
        use crate::infrastructure::providers::bilibili::PlaybackSource;
        let source = PlaybackSource {
            quality_id: 0,
            audio_url: "https://cdn.test/sample.mp4".into(),
            backup_urls: vec![],
            mime_type: "video/mp4".into(),
            codecs: String::new(),
            bandwidth: 321_907,
        };
        for export in ["auto", "original"] {
            let format = download_media_format(&source, 0, export).unwrap();
            assert!(!format.extract_flac);
            assert_eq!(format.extension, "mp4");
            assert_eq!(
                download_filename(
                    "Sample",
                    "BV1fs411U7ot",
                    3939226,
                    &format.quality_tag,
                    format.extension
                ),
                "Sample-BV1fs411U7ot-3939226-Original.mp4"
            );
        }
        assert!(download_media_format(&source, 0, "flac").is_err());
        assert!(download_media_format(&source, 30280, "auto").is_err());
    }

    #[test]
    fn download_filename_fits_media_store_without_cutting_multibyte_characters() {
        use super::download_filename;

        let bvid = "BV1v5wyzBESJ";
        let cid = 25_704_793_303;
        let suffix = format!("-{bvid}-{cid}-HiRes.flac");
        for character in ["歌", "🎵"] {
            let title = character.repeat(80);
            let filename = download_filename(&title, bvid, cid, "HiRes", "flac");
            assert!(format!(".pending-1795573281-{filename}").len() <= 255);
            let truncated_title = filename.strip_suffix(&suffix).unwrap();
            assert!(title.starts_with(truncated_title));
            assert!(truncated_title.len() + character.len() + suffix.len() > 235);
        }
        assert_eq!(
            download_filename("歌名", bvid, cid, "AAC-192k", "m4a"),
            format!("歌名-{bvid}-{cid}-AAC-192k.m4a")
        );
    }

    #[test]
    fn flac_kept_inside_mp4_is_not_rewritten_for_tags() {
        use super::download_media_format;
        use crate::infrastructure::providers::bilibili::PlaybackSource;
        let source = |quality_id: u32, mime: &str, codecs: &str| PlaybackSource {
            quality_id,
            audio_url: "https://cdn.test/sample.m4a".into(),
            backup_urls: vec![],
            mime_type: mime.into(),
            codecs: codecs.into(),
            bandwidth: 1_000_000,
        };

        // Keeping the original container leaves FLAC inside MP4.
        let kept =
            download_media_format(&source(30251, "audio/mp4", "fLaC"), 30251, "original").unwrap();
        assert_eq!(kept.extension, "m4a");
        assert!(!kept.extract_flac);
        assert!(kept.embedded_flac);

        // The default export extracts a real FLAC file, which is tagged.
        let extracted =
            download_media_format(&source(30251, "audio/mp4", "fLaC"), 30251, "auto").unwrap();
        assert_eq!(extracted.extension, "flac");
        assert!(extracted.extract_flac);
        assert!(!extracted.embedded_flac);

        // AAC in MP4 is a normal `ilst` target.
        let aac =
            download_media_format(&source(30280, "audio/mp4", "mp4a.40.2"), 30280, "auto").unwrap();
        assert_eq!(aac.extension, "m4a");
        assert!(!aac.embedded_flac);
    }
}

#[cfg(test)]
mod export_tests {
    use super::*;

    #[test]
    fn selected_exports_validate_every_path_and_deduplicate_ids_before_exporting() {
        let temp = std::env::temp_dir().join(format!("exports-{}", uuid::Uuid::new_v4()));
        let directory = temp.join("downloads");
        std::fs::create_dir_all(&directory).unwrap();
        let directory = directory.canonicalize().unwrap();
        let first = directory.join("first.m4a");
        let second = directory.join("second.m4a");
        let outside = temp.join("outside.m4a");
        for file in [&first, &second, &outside] {
            std::fs::write(file, "").unwrap();
        }
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE downloads(id TEXT, target_path TEXT, status TEXT)")
            .unwrap();
        for (id, path, status) in [
            ("first", &first, "completed"),
            ("second", &second, "completed"),
            ("outside", &outside, "completed"),
            ("failed", &second, "failed"),
        ] {
            db.execute(
                "INSERT INTO downloads VALUES(?1,?2,?3)",
                rusqlite::params![id, path.to_str().unwrap(), status],
            )
            .unwrap();
        }
        let resolve = |ids: &[&str]| {
            download_export_paths(
                &db,
                &directory,
                &ids.iter().map(|id| id.to_string()).collect::<Vec<_>>(),
            )
        };
        assert_eq!(
            resolve(&["second", "first", "second"]).unwrap(),
            vec![second, first]
        );
        for ids in [&[][..], &["first", "outside"], &["failed"], &["missing"]] {
            assert!(resolve(ids).is_err());
        }
        std::fs::remove_dir_all(temp).unwrap();
    }
}
