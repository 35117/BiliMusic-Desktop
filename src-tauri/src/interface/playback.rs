use super::error::CommandError;
use crate::domain::loudness::{
    LoudnessDescriptor, LoudnessMode, resolve_local_target_lufs, window_weight,
};
use crate::infrastructure::database::{Database, account_session};
use crate::infrastructure::media_proxy::MediaProxy;
use crate::infrastructure::providers::bilibili::BilibiliProvider;
use crate::infrastructure::repositories::library::{
    LibraryRepository, PlaybackCheckpoint, TrackRecord,
};
use crate::infrastructure::repositories::loudness::{LoudnessRepository, MAX_WINDOW_ITEMS};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Manager, State};

#[tauri::command]
pub fn collection_progress(
    database: State<'_, Database>,
    reference: String,
) -> Result<
    Option<crate::infrastructure::repositories::collections::CollectionProgress>,
    CommandError,
> {
    let connection = database.0.lock().map_err(CommandError::database)?;
    crate::infrastructure::repositories::collections::progress(&connection, &reference)
        .map_err(CommandError::database)
}

#[tauri::command]
pub fn playback_position(
    app: tauri::AppHandle,
    database: State<'_, Database>,
    track_id: String,
    seconds: Option<f64>,
    observed_at: Option<i64>,
    scope: Option<String>,
    collection_ref: Option<String>,
) -> Result<f64, CommandError> {
    let connection = database
        .0
        .lock()
        .map_err(|_| CommandError::database("数据库正忙"))?;
    if let (Some(seconds), Some(observed_at), Some(scope)) = (seconds, observed_at, scope) {
        if !super::media::playback_account_matches(&connection, &scope)
            .map_err(CommandError::database)?
        {
            return Ok(0.0);
        }
        let references = crate::infrastructure::repositories::collections::sync_progress_for_track(
            &connection,
            collection_ref.as_deref(),
            &track_id,
            seconds,
            observed_at,
        )
        .map_err(CommandError::database)?;
        let position = LibraryRepository::playback_position(&connection, &track_id)
            .map_err(CommandError::database)?;
        drop(connection);
        emit_collection_progress(&app, references);
        return Ok(position);
    }
    LibraryRepository::playback_position(&connection, &track_id).map_err(CommandError::database)
}

pub(crate) fn emit_collection_progress(app: &tauri::AppHandle, references: Vec<String>) {
    use tauri::Emitter;
    for reference in references {
        let _ = app.emit("collection-progress-changed", reference);
    }
}

#[tauri::command]
pub fn playback_checkpoint(
    database: State<'_, Database>,
    track_id: String,
    scope: String,
) -> Result<Option<PlaybackCheckpoint>, CommandError> {
    scoped_checkpoint(&database, &track_id, &scope)
}

fn scoped_checkpoint(
    database: &Database,
    track_id: &str,
    scope: &str,
) -> Result<Option<PlaybackCheckpoint>, CommandError> {
    let connection = database
        .0
        .try_lock()
        .map_err(|_| CommandError::database("数据库正忙"))?;
    if !super::media::playback_account_matches(&connection, scope)
        .map_err(CommandError::database)?
    {
        return Ok(None);
    }
    LibraryRepository::playback_checkpoint(&connection, track_id).map_err(CommandError::database)
}

#[cfg(any(test, target_os = "android", target_os = "ios", target_env = "ohos"))]
fn newer_resume_position(
    checkpoint: Option<(f64, i64)>,
    after: i64,
    duration: f64,
    threshold: f64,
) -> Option<f64> {
    let (seconds, observed_at) = checkpoint?;
    (after > 0
        && observed_at > after
        && threshold >= 0.0
        && (threshold == 0.0 || duration >= threshold)
        && seconds.is_finite()
        && seconds >= 0.0
        && (seconds == 0.0 || seconds >= 1.0 && (duration <= 0.0 || seconds < duration - 1.0)))
        .then_some(seconds)
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
pub(crate) fn native_resume_checkpoint(
    app: &tauri::AppHandle,
    payload: serde_json::Value,
) -> serde_json::Value {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request {
        track_id: String,
        account_session: String,
        after: i64,
        duration: f64,
        threshold: f64,
    }
    let position = serde_json::from_value::<Request>(payload)
        .ok()
        .and_then(|r| {
            let checkpoint =
                scoped_checkpoint(&app.state::<Database>(), &r.track_id, &r.account_session)
                    .ok()
                    .flatten()
                    .map(|checkpoint| (checkpoint.seconds, checkpoint.observed_at));
            newer_resume_position(checkpoint, r.after, r.duration, r.threshold)
        });
    serde_json::json!({"kind":"resume-checkpoint","position":position})
}

#[cfg(test)]
mod resume_checkpoint_tests {
    use super::newer_resume_position;

    #[test]
    fn handoff_compares_observation_times_and_keeps_explicit_restart() {
        assert_eq!(
            newer_resume_position(Some((70.0, 30)), 20, 180.0, 0.0),
            Some(70.0)
        );
        assert_eq!(
            newer_resume_position(Some((0.0, 30)), 20, 180.0, 0.0),
            Some(0.0)
        );
        assert_eq!(
            newer_resume_position(Some((12.0, 20)), 20, 180.0, 0.0),
            None
        );
        assert_eq!(
            newer_resume_position(Some((12.0, 30)), 20, 180.0, -1.0),
            None
        );
        assert_eq!(
            newer_resume_position(Some((12.0, 30)), 20, 180.0, 240.0),
            None
        );
        assert_eq!(
            newer_resume_position(Some((179.0, 30)), 20, 180.0, 0.0),
            None
        );
        assert_eq!(newer_resume_position(Some((12.0, 30)), 0, 180.0, 0.0), None);
    }
}

#[derive(Default)]
pub struct LoudnessSession(Mutex<LoudnessSessionState>);

#[derive(Clone, Default)]
struct LoudnessSessionState {
    mode: LoudnessMode,
    queue_key: Option<u64>,
    account: String,
    previous_target_lufs: Option<f64>,
    previous_track: Option<String>,
    track_anchor: Option<f64>,
    operation: u64,
    revision: u64,
    context_version: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoudnessWindowItem {
    track_id: String,
    distance: u32,
}

impl LoudnessSessionState {
    fn accepts(&self, queue_key: Option<u64>, revision: Option<u64>) -> bool {
        revision.is_none_or(|revision| revision >= self.revision)
            && queue_key.is_none_or(|key| self.queue_key.is_none_or(|active| key >= active))
    }

    fn select(
        &mut self,
        account: &str,
        mode: Option<LoudnessMode>,
        queue_key: Option<u64>,
        revision: Option<u64>,
    ) {
        let account_changed = self.account != account;
        let mut context_changed = account_changed;
        if account_changed {
            self.account = account.to_owned();
            self.queue_key = None;
        }
        let mut reset = account_changed;
        if let Some(mode) = mode {
            reset |= self.queue_key != queue_key;
            reset |= mode != self.mode && (!mode.is_enabled() || self.mode == LoudnessMode::Local);
            context_changed |= self.mode != mode
                || self.queue_key != queue_key
                || revision.is_some_and(|revision| revision != self.revision);
            self.mode = mode;
            self.queue_key = queue_key;
            self.revision = revision.unwrap_or(self.revision);
        }
        if context_changed {
            self.context_version += 1;
        }
        if reset {
            self.previous_target_lufs = None;
            self.previous_track = None;
            self.track_anchor = None;
        }
    }

    fn gain(
        &mut self,
        c: &rusqlite::Connection,
        track: &TrackRecord,
        descriptor: Option<&LoudnessDescriptor>,
        window: Option<&[LoudnessWindowItem]>,
    ) -> rusqlite::Result<f64> {
        match self.mode {
            LoudnessMode::Off => return Ok(0.0),
            LoudnessMode::Global => return Ok(global_gain(descriptor)),
            LoudnessMode::Local => {}
        }
        let mut samples: Vec<_> = descriptor
            .into_iter()
            .map(|d| (d.achievable_lufs(), window_weight(0)))
            .collect();
        if let Some(window) = window {
            let neighbors: Vec<_> = window
                .iter()
                .take(MAX_WINDOW_ITEMS)
                .filter(|item| item.track_id != track.id && (1..=3).contains(&item.distance))
                .collect();
            let ids: Vec<_> = neighbors.iter().map(|item| item.track_id.clone()).collect();
            let mut cached = LoudnessRepository::get_for_track_ids(c, &ids)?;
            for item in neighbors {
                if let Some(d) = cached.remove(&item.track_id) {
                    samples.push((d.achievable_lufs(), window_weight(item.distance as usize)));
                }
            }
        } else {
            let recent = LoudnessRepository::recent_achievable_lufs(c, &track.bvid, track.cid, 3)?;
            samples.extend(
                recent
                    .into_iter()
                    .enumerate()
                    .map(|(index, lufs)| (lufs, window_weight(index + 1))),
            );
        }
        // Re-resolving the same track (for example after an audio-quality change)
        // must not consume another adjacent-track step.
        if self.previous_track.as_deref() != Some(&track.id) {
            self.track_anchor = self.previous_target_lufs;
            self.previous_track = Some(track.id.clone());
        }
        let target = resolve_local_target_lufs(&samples, self.track_anchor);
        self.previous_target_lufs = Some(target);
        Ok(descriptor.map_or(0.0, |d| d.gain_db_for_target(target)))
    }
}

fn global_gain(descriptor: Option<&LoudnessDescriptor>) -> f64 {
    descriptor.map_or(0.0, LoudnessDescriptor::gain_db)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoudnessGain {
    gain_db: f64,
}

#[tauri::command]
pub fn playback_configure_loudness(
    database: State<'_, Database>,
    loudness: State<'_, LoudnessSession>,
    mode: LoudnessMode,
    track_id: Option<String>,
    window: Option<Vec<LoudnessWindowItem>>,
    queue_key: Option<u64>,
    revision: Option<u64>,
) -> Result<LoudnessGain, CommandError> {
    let connection = database.0.lock().map_err(CommandError::database)?;
    configure_loudness(
        &connection,
        &loudness,
        mode,
        track_id.as_deref(),
        window.as_deref(),
        queue_key,
        revision,
    )
}

fn configure_loudness(
    c: &rusqlite::Connection,
    loudness: &LoudnessSession,
    mode: LoudnessMode,
    track_id: Option<&str>,
    window: Option<&[LoudnessWindowItem]>,
    queue_key: Option<u64>,
    revision: Option<u64>,
) -> Result<LoudnessGain, CommandError> {
    let account = account_session(c).map_err(CommandError::database)?;
    let mut state = loudness.0.lock().map_err(CommandError::database)?;
    if !state.accepts(queue_key, revision) {
        return Ok(LoudnessGain { gain_db: 0.0 });
    }
    state.select(&account, Some(mode), queue_key, revision);
    let gain_db = if let Some(id) = track_id
        && let Some(track) = LibraryRepository::get(c, id).map_err(CommandError::database)?
    {
        let descriptor = LoudnessRepository::get_for_track_ids(c, &[id.to_owned()])
            .map_err(CommandError::database)?;
        state
            .gain(
                c,
                &track,
                descriptor.get(id),
                Some(window.unwrap_or_default()),
            )
            .map_err(CommandError::database)?
    } else {
        0.0
    };
    Ok(LoudnessGain { gain_db })
}

struct PlanLoudness<'a> {
    session: &'a LoudnessSession,
    mode: Option<LoudnessMode>,
    window: Option<Vec<LoudnessWindowItem>>,
    queue_key: Option<u64>,
    revision: Option<u64>,
    current: Option<&'a (dyn Fn() -> bool + Sync)>,
    expected_account: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackPlan {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upgrade_url: Option<String>,
    pub loudness_gain_db: f64,
    pub source: crate::infrastructure::diagnostics::Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_quality: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_quality: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
}
impl PlaybackPlan {
    fn direct(url: String, source: crate::infrastructure::diagnostics::Source) -> Self {
        Self {
            url,
            upgrade_url: None,
            loudness_gain_db: 0.0,
            source,
            requested_quality: None,
            actual_quality: None,
            codec: None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PlaybackStartup {
    Selected,
    Progressive,
    Compatible,
}

#[tauri::command]
pub async fn track_playback_url(
    database: State<'_, Database>,
    provider: State<'_, BilibiliProvider>,
    media_proxy: State<'_, MediaProxy>,
    track_id: String,
    refresh: Option<bool>,
    prefer_online: Option<bool>,
) -> Result<String, CommandError> {
    playback_plan(PlaybackPlanRequest {
        database: &database,
        provider: &provider,
        media_proxy: &media_proxy,
        track_id,
        refresh,
        prefer_online,
        startup: PlaybackStartup::Selected,
        offline_only: false,
    })
    .await
    .map(|plan| plan.url)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackLoudnessOptions {
    mode: LoudnessMode,
    window: Vec<LoudnessWindowItem>,
    queue_key: u64,
    revision: u64,
}

#[tauri::command]
pub async fn track_playback_plan(
    app: tauri::AppHandle,
    track_id: String,
    refresh: Option<bool>,
    prefer_online: Option<bool>,
    offline_only: Option<bool>,
    loudness: Option<PlaybackLoudnessOptions>,
) -> Result<PlaybackPlan, CommandError> {
    let offline_only = offline_only.unwrap_or(false);
    let prefer_online = prefer_online.filter(|_| !offline_only);
    let session = app.state::<LoudnessSession>();
    playback_plan_with_loudness(
        PlaybackPlanRequest {
            database: &app.state::<Database>(),
            provider: &app.state::<BilibiliProvider>(),
            media_proxy: &app.state::<MediaProxy>(),
            track_id,
            refresh,
            prefer_online,
            startup: if prefer_online == Some(true) {
                PlaybackStartup::Selected
            } else {
                PlaybackStartup::Progressive
            },
            offline_only,
        },
        loudness.map(|options| PlanLoudness {
            session: &session,
            mode: Some(options.mode),
            window: Some(options.window),
            queue_key: Some(options.queue_key),
            revision: Some(options.revision),
            current: None,
            expected_account: None,
        }),
    )
    .await
}

// Native autoplay resolves against the configured session and recent measurements.
#[cfg(any(test, target_os = "android", target_os = "ios", target_env = "ohos"))]
pub(crate) async fn native_playback_plan(
    app: &tauri::AppHandle,
    track_id: String,
    refresh: bool,
    offline_only: bool,
    compatible: bool,
    current: &(dyn Fn() -> bool + Sync),
    expected_account: Option<&str>,
) -> Result<PlaybackPlan, CommandError> {
    playback_plan_with_loudness(
        PlaybackPlanRequest {
            database: &app.state::<Database>(),
            provider: &app.state::<BilibiliProvider>(),
            media_proxy: &app.state::<MediaProxy>(),
            track_id,
            refresh: Some(refresh),
            prefer_online: compatible.then_some(true),
            startup: if compatible {
                PlaybackStartup::Compatible
            } else {
                PlaybackStartup::Progressive
            },
            offline_only,
        },
        Some(PlanLoudness {
            session: &app.state::<LoudnessSession>(),
            mode: None,
            window: None,
            queue_key: None,
            revision: None,
            current: Some(current),
            expected_account,
        }),
    )
    .await
}

struct PlaybackPlanRequest<'a> {
    database: &'a Database,
    provider: &'a BilibiliProvider,
    media_proxy: &'a MediaProxy,
    track_id: String,
    refresh: Option<bool>,
    prefer_online: Option<bool>,
    startup: PlaybackStartup,
    offline_only: bool,
}

async fn playback_plan(request: PlaybackPlanRequest<'_>) -> Result<PlaybackPlan, CommandError> {
    playback_plan_with_loudness(request, None).await
}

async fn playback_plan_with_loudness(
    request: PlaybackPlanRequest<'_>,
    loudness: Option<PlanLoudness<'_>>,
) -> Result<PlaybackPlan, CommandError> {
    let PlaybackPlanRequest {
        database,
        ref track_id,
        ..
    } = request;
    let (track, paths, account, operation) = {
        let connection = database
            .0
            .lock()
            .map_err(|_| CommandError::database("数据库正忙"))?;
        let track = LibraryRepository::get(&connection, track_id)
            .map_err(CommandError::database)?
            .ok_or_else(|| CommandError::new("track_missing", "歌曲不存在", false))?;
        let mut statement = connection.prepare("SELECT target_path FROM downloads WHERE track_id=?1 AND status='completed' ORDER BY updated_at DESC").map_err(CommandError::database)?;
        let paths = statement
            .query_map([track_id], |row| row.get::<_, String>(0))
            .map_err(CommandError::database)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(CommandError::database)?;
        let account = account_session(&connection).map_err(CommandError::database)?;
        let operation = if let Some(options) = &loudness {
            validate_loudness_scope(options, &account)?;
            let mut state = options.session.0.lock().map_err(CommandError::database)?;
            if !state.accepts(options.queue_key, options.revision) {
                None
            } else {
                state.select(&account, options.mode, options.queue_key, options.revision);
                state.operation += 1;
                Some((state.operation, state.context_version))
            }
        } else {
            None
        };
        (track, paths, account, operation)
    };
    let mut plan = source_plan(&request, &track, paths, &account).await?;
    let fresh = if matches!(
        plan.source,
        crate::infrastructure::diagnostics::Source::Online
    ) {
        request
            .provider
            .cached_loudness(&track.bvid, track.cid)
            .await
    } else {
        None
    };
    let connection = database.0.lock().map_err(CommandError::database)?;
    let active_account = account_session(&connection).map_err(CommandError::database)?;
    if active_account != account {
        return Err(CommandError::new(
            "account_changed",
            "播放账号已变更，请重新播放",
            false,
        ));
    }
    if let Some(options) = &loudness {
        validate_loudness_scope(options, &active_account)?;
    }
    if let Some(fresh) = &fresh {
        let _ = LoudnessRepository::save_for_session(&connection, &account, fresh);
    }
    let descriptor = fresh.or_else(|| {
        LoudnessRepository::get(&connection, &track.bvid, track.cid)
            .ok()
            .flatten()
    });
    plan.loudness_gain_db = global_gain(descriptor.as_ref());
    if let Some(options) = loudness {
        let mut state = options.session.0.lock().map_err(CommandError::database)?;
        if operation == Some((state.operation, state.context_version)) && state.account == account {
            plan.loudness_gain_db = state
                .gain(
                    &connection,
                    &track,
                    descriptor.as_ref(),
                    options.window.as_deref(),
                )
                .unwrap_or(plan.loudness_gain_db);
        } else if state.account == account {
            // Return a usable gain without advancing the session for a superseded plan.
            let mut detached = state.clone();
            plan.loudness_gain_db = detached
                .gain(
                    &connection,
                    &track,
                    descriptor.as_ref(),
                    options.window.as_deref(),
                )
                .unwrap_or(plan.loudness_gain_db);
        }
    }
    Ok(plan)
}

async fn source_plan(
    request: &PlaybackPlanRequest<'_>,
    track: &TrackRecord,
    paths: Vec<String>,
    account: &str,
) -> Result<PlaybackPlan, CommandError> {
    let PlaybackPlanRequest {
        database,
        provider,
        media_proxy,
        ref track_id,
        refresh,
        prefer_online,
        startup,
        offline_only,
    } = *request;
    use crate::infrastructure::diagnostics::Source;
    media_proxy.ensure_running().await.map_err(|_| {
        CommandError::new(
            "proxy_unavailable",
            "本机音频服务恢复失败，请稍后重试",
            true,
        )
    })?;
    for path in paths
        .into_iter()
        .filter(|_| !prefer_online.unwrap_or(false))
    {
        let path = std::path::PathBuf::from(path);
        if tokio::fs::metadata(&path)
            .await
            .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
        {
            if !offline_only {
                media_proxy.backfill_companions(track, account);
            }
            return Ok(PlaybackPlan::direct(
                media_proxy.register_local(path).await,
                Source::LocalDownload,
            ));
        }
    }
    let quality = {
        let c = database
            .0
            .lock()
            .map_err(|_| CommandError::database("数据库正忙"))?;
        crate::interface::media::preferences(&c).map_err(CommandError::database)?
    };
    if !prefer_online.unwrap_or(false)
        && let Some(url) = media_proxy
            .complete_cached_audio(track_id, quality.audio_id)
            .await
    {
        if !offline_only {
            media_proxy.backfill_companions(track, account);
        }
        return Ok(PlaybackPlan::direct(
            media_proxy
                .platform_cached_url(url, track.duration_seconds)
                .await,
            Source::Cache,
        ));
    }
    if offline_only {
        return Err(CommandError::new(
            "offline_unavailable",
            "此歌曲尚未保存在本机",
            false,
        ));
    }
    if refresh.unwrap_or(false) {
        media_proxy
            .refresh_connections()
            .await
            .map_err(CommandError::provider)?;
        provider.invalidate_playback(&track.bvid, track.cid).await;
    }
    let sources = match startup {
        PlaybackStartup::Progressive => {
            provider
                .playback_startup_sources(&track.bvid, track.cid, quality.audio_id)
                .await
        }
        PlaybackStartup::Selected => provider
            .playback_source_with_quality(&track.bvid, track.cid, quality.audio_id)
            .await
            .map(|source| (source, None)),
        PlaybackStartup::Compatible => provider
            .compatible_audio_source(&track.bvid, track.cid)
            .await
            .map(|source| (source, None)),
    };
    let (source, initial) = match sources {
        Ok(source) => source,
        Err(error) => {
            if prefer_online.unwrap_or(false) {
                return Err(CommandError::audio_source(error));
            }
            if let Some(url) = media_proxy.cached_audio(track_id, quality.audio_id).await {
                return Ok(PlaybackPlan::direct(
                    media_proxy
                        .platform_cached_url(url, track.duration_seconds)
                        .await,
                    Source::Cache,
                ));
            }
            return Err(CommandError::audio_source(error));
        }
    };
    let target_quality = source.quality_id;
    let target_codecs = source.codecs.clone();
    let target_codec = (!target_codecs.is_empty()).then(|| target_codecs.clone());
    if startup == PlaybackStartup::Compatible {
        // The decoder might have rejected the cached bytes of this same rendition.
        let url = media_proxy
            .register_stream(source.audio_url, source.backup_urls, source.mime_type)
            .await;
        return Ok(PlaybackPlan {
            requested_quality: Some(quality.audio_id),
            actual_quality: Some(target_quality),
            codec: target_codec,
            ..PlaybackPlan::direct(url, Source::Online)
        });
    }
    let target_bandwidth = source.bandwidth;
    let target = media_proxy
        .register_scoped_audio(
            track_id,
            &track.bvid,
            track.cid,
            quality.audio_id,
            source,
            Some(account),
        )
        .await;
    if let Some(initial) = initial {
        let target = media_proxy
            .platform_upgrade_url(target, track.duration_seconds, &target_codecs)
            .await;
        let target = media_proxy.guard_upgrade(&target, target_bandwidth).await;
        let initial_quality = initial.quality_id;
        let initial_codecs = initial.codecs.clone();
        let url = media_proxy
            .register_scoped_audio(
                track_id,
                &track.bvid,
                track.cid,
                initial.quality_id,
                initial,
                Some(account),
            )
            .await;
        let url = media_proxy
            .platform_audio_url(url, track.duration_seconds, &initial_codecs)
            .await;
        Ok(PlaybackPlan {
            upgrade_url: Some(target),
            requested_quality: Some(quality.audio_id),
            actual_quality: Some(initial_quality),
            codec: Some(initial_codecs),
            ..PlaybackPlan::direct(url, Source::Online)
        })
    } else {
        let target = media_proxy
            .platform_audio_url(target, track.duration_seconds, &target_codecs)
            .await;
        Ok(PlaybackPlan {
            requested_quality: Some(quality.audio_id),
            actual_quality: Some(target_quality),
            codec: target_codec,
            ..PlaybackPlan::direct(target, Source::Online)
        })
    }
}

fn validate_loudness_scope(options: &PlanLoudness<'_>, account: &str) -> Result<(), CommandError> {
    if options.current.is_some_and(|current| !current())
        || options
            .expected_account
            .is_some_and(|expected| expected != account)
    {
        return Err(CommandError::new(
            "account_changed",
            "播放账号已变更，请重新播放",
            false,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod loudness_playback_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn loudness_configuration_uses_achievable_loudness_and_rejects_old_contexts() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        crate::infrastructure::migrations::migrate(&c).unwrap();
        let account = account_session(&c).unwrap();
        for (id, cid, measured, peak) in [
            ("current", 1, -20.0, -18.0),
            ("neighbor", 2, -23.0, -8.0),
            ("second", 3, -22.0, -7.0),
        ] {
            c.execute(
                "INSERT INTO source_items(id,provider,bvid,cid,page,source_title) VALUES(?1,'bilibili','BVtest',?2,?2,'Sample')",
                rusqlite::params![id, cid],
            ).unwrap();
            c.execute(
                "INSERT INTO tracks(id,source_item_id,title,duration_seconds) VALUES(?1,?1,'Sample',120)",
                [id],
            ).unwrap();
            let descriptor = LoudnessDescriptor::from_volume(
                "BVtest",
                cid,
                &json!({"measured_i": measured, "measured_tp": peak}),
            )
            .unwrap();
            LoudnessRepository::save_for_session(&c, &account, &descriptor).unwrap();
        }
        let session = LoudnessSession::default();
        let window = [("neighbor", 2), ("second", 1)].map(|(id, distance)| LoudnessWindowItem {
            track_id: id.into(),
            distance,
        });
        let gain = |mode, key, rev| {
            configure_loudness(
                &c,
                &session,
                mode,
                Some("current"),
                Some(&window),
                Some(key),
                Some(rev),
            )
            .unwrap()
            .gain_db
        };
        assert_eq!(gain(LoudnessMode::Off, 1, 1), 0.0);
        assert_eq!(gain(LoudnessMode::Global, 1, 2), 1.0);
        let local = gain(LoudnessMode::Local, 1, 3);
        let expected_target =
            resolve_local_target_lufs(&[(-14.0, 1.0), (-17.0, 0.60), (-17.0, 0.85)], None);
        assert!((local - (expected_target + 20.0)).abs() < 1e-10);
        assert_eq!(gain(LoudnessMode::Local, 1, 3), local);
        assert_eq!(gain(LoudnessMode::Local, 2, 3), local);
        assert_eq!(gain(LoudnessMode::Off, 1, 3), 0.0);
        assert_eq!(gain(LoudnessMode::Global, 2, 2), 0.0);

        let mut state = session.0.lock().unwrap();
        assert_eq!(state.mode, LoudnessMode::Local);
        assert_eq!(state.queue_key, Some(2));
        let current = LibraryRepository::get(&c, "current").unwrap().unwrap();
        let descriptor = LoudnessRepository::get(&c, &current.bvid, current.cid).unwrap();
        let fallback_gain = state.gain(&c, &current, descriptor.as_ref(), None).unwrap();
        assert!((fallback_gain - local).abs() < 1e-10);
        state.select("new account session", None, None, None);
        assert_eq!(state.previous_target_lufs, None);
        assert_eq!(state.track_anchor, None);
    }
}

#[cfg(test)]
mod progressive_mp4_tests {
    use super::*;
    use crate::infrastructure::diagnostics::Source;
    use crate::infrastructure::repositories::downloads::DownloadRepository;
    use serde_json::json;

    #[tokio::test]
    async fn playback_plan_keeps_progressive_mp4_direct_for_online_and_downloaded_audio() {
        let (bvid, cid, id) = ("BV1fs411U7ot", 3939226, "bilibili:BV1fs411U7ot:3939226");
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        crate::infrastructure::migrations::migrate(&connection).unwrap();
        connection.execute(
            "INSERT INTO source_items(id,provider,bvid,cid,page,source_title) VALUES(?1,'bilibili',?2,?3,6,'Sample')",
            rusqlite::params![id, bvid, cid],
        ).unwrap();
        connection.execute(
            "INSERT INTO tracks(id,source_item_id,title,duration_seconds) VALUES(?1,?1,'Sample',225)",
            [id],
        ).unwrap();
        connection
            .execute(
                "INSERT INTO playback_preferences(id,audio_id,video_height) VALUES(1,30280,0)",
                [],
            )
            .unwrap();
        let provider = BilibiliProvider::new().unwrap();
        provider.seed_playurl(bvid, cid, json!({
            "dash":null, "format":"hdmp4", "timelength":225419,
            "durl":[{"order":1,"url":"https://cdn.test/sample.mp4","size":9070502,"length":225419}]
        }), 225).await;
        let proxy = MediaProxy::start().await.unwrap();
        let db = Database(std::sync::Mutex::new(connection), std::path::PathBuf::new());
        for startup in [
            PlaybackStartup::Selected,
            PlaybackStartup::Progressive,
            PlaybackStartup::Compatible,
        ] {
            let plan = playback_plan(PlaybackPlanRequest {
                database: &db,
                provider: &provider,
                media_proxy: &proxy,
                track_id: id.into(),
                refresh: None,
                prefer_online: None,
                startup,
                offline_only: false,
            })
            .await
            .unwrap();
            assert!(matches!(plan.source, Source::Online));
            assert_eq!(plan.requested_quality, Some(30280));
            assert_eq!(plan.actual_quality, Some(0));
            assert!(plan.codec.is_none());
            assert!(plan.upgrade_url.is_none());
            assert!(plan.url.starts_with("http://127.0.0.1:"));
            assert!(!plan.url.ends_with("index.m3u8"));
        }

        let path =
            std::env::temp_dir().join(format!("bilimusic-playback-{}.mp4", uuid::Uuid::new_v4()));
        let sample = b"\0\0\0\x0cftypisom";
        std::fs::write(&path, sample).unwrap();
        {
            let c = db.0.lock().unwrap();
            DownloadRepository::create(&c, "download", id, path.to_str().unwrap()).unwrap();
            DownloadRepository::complete(&c, "download", sample.len() as i64).unwrap();
        }
        let plan = playback_plan(PlaybackPlanRequest {
            database: &db,
            provider: &provider,
            media_proxy: &proxy,
            track_id: id.into(),
            refresh: None,
            prefer_online: None,
            startup: PlaybackStartup::Progressive,
            offline_only: true,
        })
        .await
        .unwrap();
        assert!(matches!(plan.source, Source::LocalDownload));
        let response = reqwest::Client::new()
            .get(plan.url)
            .header("range", "bytes=4-7")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 206);
        assert_eq!(response.headers()["content-type"], "video/mp4");
        assert_eq!(response.bytes().await.unwrap().as_ref(), b"ftyp");
        std::fs::remove_file(path).unwrap();
    }
}
