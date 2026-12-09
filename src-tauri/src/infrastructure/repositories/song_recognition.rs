use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedSongRecognition {
    pub cache_key: String,
    pub source_title: String,
    pub title: String,
    pub artist: String,
    pub provider: String,
    pub confidence: String,
    pub updated_at: i64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploaderAffinity {
    pub uploader_id: i64,
    pub uploader_name: String,
    pub music_plays: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArtistSongs {
    pub artist: String,
    pub songs: Vec<String>,
}

const DAY_MS: i64 = 86_400_000;

pub struct SongRecognitionRepository;

impl SongRecognitionRepository {
    pub fn artist_songs(
        c: &Connection,
        artist_key: &str,
        lexicon_version: &str,
        now: i64,
    ) -> rusqlite::Result<Option<ArtistSongs>> {
        c.query_row(
            "SELECT artist_name, songs_json FROM artist_songs_cache
             WHERE artist_key=?1 AND updated_at <= ?3 AND (
                (songs_json='[]' AND updated_at > ?3 - ?4)
                OR (songs_json<>'[]' AND (lexicon_version=?2 OR updated_at > ?3 - ?5))
             )",
            params![artist_key, lexicon_version, now, DAY_MS, 14 * DAY_MS],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map(|row| {
            row.and_then(|(artist, json)| {
                let songs = serde_json::from_str(&json).ok()?;
                Some(ArtistSongs { artist, songs })
            })
        })
    }

    pub fn put_artist_songs(
        c: &Connection,
        artist_key: &str,
        lexicon_version: &str,
        result: &ArtistSongs,
        updated_at: i64,
    ) -> rusqlite::Result<()> {
        let songs_json = serde_json::to_string(&result.songs)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        c.execute(
            "INSERT INTO artist_songs_cache(artist_key,artist_name,lexicon_version,songs_json,updated_at)
             VALUES (?1,?2,?3,?4,?5)
             ON CONFLICT(artist_key) DO UPDATE SET artist_name=excluded.artist_name,
             lexicon_version=excluded.lexicon_version,songs_json=excluded.songs_json,updated_at=excluded.updated_at
             WHERE excluded.updated_at >= artist_songs_cache.updated_at",
            params![artist_key, result.artist, lexicon_version, songs_json, updated_at],
        )?;
        Ok(())
    }

    pub fn get(c: &Connection, cache_key: &str) -> rusqlite::Result<Option<CachedSongRecognition>> {
        c.query_row(
            "SELECT cache_key,source_title,title,artist,provider,confidence,updated_at
             FROM song_recognition_cache WHERE cache_key=?1",
            [cache_key],
            |row| {
                Ok(CachedSongRecognition {
                    cache_key: row.get(0)?,
                    source_title: row.get(1)?,
                    title: row.get(2)?,
                    artist: row.get(3)?,
                    provider: row.get(4)?,
                    confidence: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )
        .optional()
    }

    pub fn put(c: &Connection, entry: &CachedSongRecognition) -> rusqlite::Result<()> {
        c.execute(
            "INSERT INTO song_recognition_cache(cache_key,source_title,title,artist,provider,confidence,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(cache_key) DO UPDATE SET source_title=excluded.source_title,title=excluded.title,
                artist=excluded.artist,provider=excluded.provider,confidence=excluded.confidence,updated_at=excluded.updated_at
             WHERE excluded.updated_at >= song_recognition_cache.updated_at",
            params![entry.cache_key, entry.source_title, entry.title, entry.artist, entry.provider, entry.confidence, entry.updated_at],
        )?;
        Ok(())
    }

    pub fn user_artists(c: &Connection) -> rusqlite::Result<Vec<String>> {
        let mut statement = c.prepare(
            "SELECT DISTINCT trim(artist) FROM metadata_overrides WHERE trim(artist) <> '' ORDER BY 1",
        )?;
        statement.query_map([], |row| row.get(0))?.collect()
    }

    pub fn uploader_affinities(c: &Connection) -> rusqlite::Result<Vec<UploaderAffinity>> {
        // History records playback starts. Cap repeats per track and count each saved
        // track once, even when it is both favorited and in multiple playlists.
        let mut statement = c.prepare(
            "WITH saved_tracks AS (
                 SELECT track_id FROM favorites UNION SELECT track_id FROM playlist_items
             ), signals AS (
                 SELECT track_id, MIN(COUNT(*), 20) AS weight FROM play_history GROUP BY track_id
                 UNION ALL SELECT track_id, 1 FROM saved_tracks
             )
             SELECT s.uploader_id, COALESCE(MAX(NULLIF(trim(s.uploader_name), '')), ''), SUM(signals.weight) AS music_plays
             FROM signals
             JOIN tracks t ON t.id=signals.track_id
             JOIN source_items s ON s.id=t.source_item_id
             WHERE s.provider='bilibili' AND s.uploader_id>0
               AND (t.duration_seconds BETWEEN 60 AND 600
                    OR EXISTS(SELECT 1 FROM metadata_overrides m WHERE m.track_id=t.id))
             GROUP BY s.uploader_id
             ORDER BY music_plays DESC, s.uploader_id
             LIMIT 200",
        )?;
        statement
            .query_map([], |row| {
                Ok(UploaderAffinity {
                    uploader_id: row.get(0)?,
                    uploader_name: row.get(1)?,
                    music_plays: row.get(2)?,
                })
            })?
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::migrations::migrate;

    #[test]
    fn song_recognition_artist_cache_migrates_and_enforces_positive_and_negative_ttls() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        c.execute_batch(
            "DROP TABLE artist_songs_cache; DELETE FROM schema_migrations WHERE version=19;
             PRAGMA user_version=18;
             INSERT INTO song_recognition_cache VALUES ('keep','源','歌','歌手','netease','high',1);",
        )
        .unwrap();
        migrate(&c).unwrap();
        migrate(&c).unwrap();
        assert_eq!(
            SongRecognitionRepository::get(&c, "keep")
                .unwrap()
                .unwrap()
                .title,
            "歌"
        );
        let positive = ArtistSongs {
            artist: "周杰伦".into(),
            songs: vec!["晴天".into()],
        };
        let negative = ArtistSongs {
            artist: "无此歌手".into(),
            songs: vec![],
        };
        let version = "2026.12.10.2";
        let next = "2026.12.11.1";
        let now = DAY_MS * 30;
        let get = |key, version, time| {
            SongRecognitionRepository::artist_songs(&c, key, version, time).unwrap()
        };
        assert_eq!(get("jaychou", version, now), None);
        SongRecognitionRepository::put_artist_songs(&c, "jaychou", version, &positive, now)
            .unwrap();
        SongRecognitionRepository::put_artist_songs(&c, "jaychou", next, &negative, now - 1)
            .unwrap();
        assert_eq!(
            get("jaychou", version, now + 15 * DAY_MS),
            Some(positive.clone())
        );
        assert_eq!(get("jaychou", next, now + 14 * DAY_MS - 1), Some(positive));
        assert_eq!(get("jaychou", next, now + 14 * DAY_MS), None);
        SongRecognitionRepository::put_artist_songs(&c, "missing", version, &negative, now)
            .unwrap();
        assert_eq!(get("missing", next, now + DAY_MS - 1), Some(negative));
        assert_eq!(get("missing", version, now + DAY_MS), None);
    }

    #[test]
    fn uploader_affinities_count_music_plays_and_saves_but_exclude_speech() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        c.execute_batch(
            "INSERT INTO source_items(id,provider,bvid,cid,uploader_id,uploader_name) VALUES
                 ('song','bilibili','BVsong',1,10,' Music UP '),
                 ('matched','bilibili','BVmatched',1,10,NULL),
                 ('speech','bilibili','BVspeech',1,20,'Lecture UP'),
                 ('study','bilibili','BVstudy',1,10,'Music UP'),
                 ('saved','bilibili','BVsaved',1,30,'Saved UP'),
                 ('unused','bilibili','BVunused',1,40,'Unused UP'),
                 ('short','bilibili','BVshort',1,20,'Lecture UP');
             INSERT INTO tracks(id,source_item_id,title,duration_seconds) VALUES
                 ('song','song','Song',60), ('matched','matched','Matched',750),
                 ('speech','speech','Lecture',601), ('study','study','Study',3600),
                 ('saved','saved','Saved',600), ('unused','unused','Unused',240),
                 ('short','short','Clip',59);
             INSERT INTO metadata_overrides(track_id,artist) VALUES ('matched','Artist');
             INSERT INTO play_history(track_id) VALUES
                 ('song'), ('song'), ('matched'), ('speech'), ('speech'), ('study'), ('short');
             INSERT INTO favorites(track_id) VALUES ('song'), ('speech'), ('saved');
             INSERT INTO playlists(id,name) VALUES ('one','One'), ('two','Two');
             INSERT INTO playlist_items(playlist_id,track_id,position) VALUES
                 ('one','saved',0), ('two','saved',0);",
        )
        .unwrap();
        assert_eq!(
            SongRecognitionRepository::uploader_affinities(&c).unwrap(),
            [
                UploaderAffinity {
                    uploader_id: 10,
                    uploader_name: "Music UP".into(),
                    music_plays: 4,
                },
                UploaderAffinity {
                    uploader_id: 30,
                    uploader_name: "Saved UP".into(),
                    music_plays: 1,
                },
            ]
        );
    }

    #[test]
    fn uploader_affinities_limit_repeat_weight_and_return_only_the_top_200() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        c.execute_batch(
            "WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<201)
             INSERT INTO source_items(id,provider,bvid,cid,uploader_id)
                 SELECT 'track-'||n,'bilibili','BVfixture',n,n FROM ids;
             INSERT INTO tracks(id,source_item_id,title,duration_seconds)
                 SELECT id,id,id,240 FROM source_items;
             INSERT INTO play_history(track_id) SELECT id FROM tracks;
             INSERT INTO play_history(track_id) SELECT 'track-201' FROM tracks;",
        )
        .unwrap();
        let affinities = SongRecognitionRepository::uploader_affinities(&c).unwrap();
        assert_eq!(affinities.len(), 200);
        assert_eq!(affinities[0].uploader_id, 201);
        assert_eq!(affinities[0].music_plays, 20);
        assert_eq!(affinities[199].uploader_id, 199);
    }

    #[test]
    fn recognition_migration_preserves_v17_metadata_and_is_idempotent() {
        let c = Connection::open_in_memory().unwrap();
        migrate(&c).unwrap();
        c.execute_batch(
            "DROP TABLE song_recognition_cache; DELETE FROM schema_migrations WHERE version=18;
             PRAGMA user_version=17;
             INSERT INTO source_items(id,provider,bvid,cid) VALUES('track','bilibili','BVtest',1);
             INSERT INTO tracks(id,source_item_id,title) VALUES('track','track','原始标题');
             INSERT INTO metadata_overrides(track_id,artist) VALUES('track',' 用户歌手 ');",
        )
        .unwrap();
        migrate(&c).unwrap();
        migrate(&c).unwrap();
        assert_eq!(SongRecognitionRepository::get(&c, "missing").unwrap(), None);
        assert_eq!(
            SongRecognitionRepository::user_artists(&c).unwrap(),
            ["用户歌手"]
        );
    }

    #[test]
    fn recognition_cache_round_trip_upsert_and_reopen() {
        let path =
            std::env::temp_dir().join(format!("recognition-{}.sqlite", uuid::Uuid::new_v4()));
        let mut entry = CachedSongRecognition {
            cache_key: "title:240".into(),
            source_title: "原始标题".into(),
            title: "歌曲".into(),
            artist: "歌手".into(),
            provider: "netease".into(),
            confidence: "high".into(),
            updated_at: 100,
        };
        {
            let c = Connection::open(&path).unwrap();
            migrate(&c).unwrap();
            SongRecognitionRepository::put(&c, &entry).unwrap();
            assert_eq!(
                SongRecognitionRepository::get(&c, &entry.cache_key).unwrap(),
                Some(entry.clone())
            );
            let old = entry.clone();
            entry.updated_at += 1;
            entry.artist = "更新歌手".into();
            SongRecognitionRepository::put(&c, &entry).unwrap();
            SongRecognitionRepository::put(&c, &old).unwrap();
        }
        let c = Connection::open(&path).unwrap();
        assert_eq!(
            SongRecognitionRepository::get(&c, &entry.cache_key).unwrap(),
            Some(entry)
        );
        drop(c);
        std::fs::remove_file(path).unwrap();
    }
}
