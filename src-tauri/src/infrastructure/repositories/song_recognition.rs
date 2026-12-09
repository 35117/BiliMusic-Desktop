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

pub struct SongRecognitionRepository;

impl SongRecognitionRepository {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::migrations::migrate;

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
