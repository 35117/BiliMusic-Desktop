//! Plugin-private binary storage.
//!
//! ```text
//! <app_data>/plugin-blobs/
//!   data/<pluginId>/chunks/<sha256>   content-addressed chunks, one root per plugin
//!   uploads/<uploadId>                unfinished upload bodies
//!   index.sqlite3                     object, chunk, upload, quota and GC metadata
//! ```
//!
//! The host treats bytes as opaque and never hands a real path to a plugin.
//! This module owns the directory layout and the metadata database; the upload,
//! read-lease, dedup/GC, grant/quota and root-migration paths build on it.
//! Frozen limits live in `params`, and the root can move on Windows without
//! moving `index.sqlite3`, which is why both are addressed separately.

mod params;
mod schema;

use rusqlite::Connection;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use params::UPLOAD_TTL_SECONDS;

#[derive(Debug, thiserror::Error)]
pub enum BlobError {
    #[error("Blob 存储目录不可用")]
    Io(#[source] std::io::Error),
    #[error("Blob 元数据库不可用")]
    Database(#[source] rusqlite::Error),
}

/// A device-scoped Blob root. One instance exists per installation, not per
/// account, and account switching never partitions stored objects.
#[derive(Clone, Debug)]
pub struct BlobStorage {
    root: PathBuf,
}

impl BlobStorage {
    /// Creates the directory layout and the metadata database, then drops
    /// uploads that outlived `UPLOAD_TTL_SECONDS` together with temporary
    /// files that no upload row references (for example after a crash).
    ///
    /// Startup treats a failure as "Blob unavailable" and keeps the rest of the
    /// app running; no plugin content is touched.
    pub fn initialize(root: impl Into<PathBuf>) -> Result<Self, BlobError> {
        let storage = Self { root: root.into() };
        fs::create_dir_all(storage.data_root()).map_err(BlobError::Io)?;
        fs::create_dir_all(storage.upload_root()).map_err(BlobError::Io)?;
        let connection = storage.open()?;
        schema::migrate(&connection).map_err(BlobError::Database)?;
        storage.clean_uploads(&connection)?;
        Ok(storage)
    }

    /// Root of the movable chunk tree; `data/<pluginId>/chunks/<sha256>`.
    fn data_root(&self) -> PathBuf {
        self.root.join("data")
    }

    fn upload_root(&self) -> PathBuf {
        self.root.join("uploads")
    }

    /// Metadata stays in the app data directory and never follows a root
    /// migration.
    fn index_path(&self) -> PathBuf {
        self.root.join("index.sqlite3")
    }

    fn open(&self) -> Result<Connection, BlobError> {
        Connection::open(self.index_path()).map_err(BlobError::Database)
    }

    fn clean_uploads(&self, connection: &Connection) -> Result<(), BlobError> {
        let cutoff = now() - UPLOAD_TTL_SECONDS;
        connection
            .execute("DELETE FROM blob_upload WHERE created_at <= ?1", [cutoff])
            .map_err(BlobError::Database)?;
        let mut statement = connection
            .prepare("SELECT id FROM blob_upload")
            .map_err(BlobError::Database)?;
        let live: HashSet<String> = statement
            .query_map([], |row| row.get(0))
            .map_err(BlobError::Database)?
            .collect::<rusqlite::Result<_>>()
            .map_err(BlobError::Database)?;
        drop(statement);
        for entry in fs::read_dir(self.upload_root()).map_err(BlobError::Io)? {
            let path = entry.map_err(BlobError::Io)?.path();
            let live_file = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| live.contains(name));
            if !live_file {
                remove_leftover(&path);
            }
        }
        Ok(())
    }
}

/// Upload bodies are host-chosen names, so anything unrecognized, including a
/// stray directory, is garbage from an interrupted upload.
fn remove_leftover(path: &Path) {
    if path.is_dir() {
        let _ = fs::remove_dir_all(path);
    } else {
        let _ = fs::remove_file(path);
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::plugins::blob::params::{DEFAULT_QUOTA_BYTES, MAX_CHUNK_BYTES};
    use rusqlite::params;

    struct TemporaryRoot(PathBuf);

    impl TemporaryRoot {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .join(format!("bilimusic-blob-{}", uuid::Uuid::new_v4()))
                .join("plugin-blobs");
            Self(root)
        }

        fn storage(&self) -> BlobStorage {
            BlobStorage::initialize(&self.0).unwrap()
        }

        fn connection(&self) -> Connection {
            Connection::open(self.0.join("index.sqlite3")).unwrap()
        }
    }

    impl Drop for TemporaryRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.0.parent().unwrap());
        }
    }

    fn tables(connection: &Connection) -> Vec<String> {
        let mut statement = connection
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap();
        statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn initialize_creates_the_layout_and_the_metadata_database() {
        let root = TemporaryRoot::new();
        let storage = root.storage();
        let connection = root.connection();
        assert_eq!(storage.data_root(), root.0.join("data"));
        assert_eq!(storage.upload_root(), root.0.join("uploads"));
        assert!(storage.data_root().is_dir());
        assert!(storage.upload_root().is_dir());
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, schema::VERSION);
        assert_eq!(
            tables(&connection),
            [
                "blob_chunk",
                "blob_gc",
                "blob_object",
                "blob_object_chunk",
                "blob_quota",
                "blob_upload",
            ]
        );
    }

    #[test]
    fn initialize_is_idempotent() {
        let root = TemporaryRoot::new();
        drop(root.storage());
        root.storage();
    }

    #[test]
    fn schema_enforces_the_frozen_key_and_namespace_limits() {
        let root = TemporaryRoot::new();
        root.storage();
        let connection = root.connection();
        let insert = |namespace: &str, key: &str| {
            connection.execute(
                "INSERT INTO blob_object
                   (plugin_id, namespace, key, manifest_json, size_bytes, revision, created_at, updated_at)
                 VALUES ('demo.plugin', ?1, ?2, '[]', 0, 'r1', 0, 0)",
                params![namespace, key],
            )
        };
        assert!(insert("notes", &"k".repeat(256)).is_ok());
        assert!(insert("notes", &"k".repeat(257)).is_err());
        assert!(insert(&"n".repeat(64), "second").is_ok());
        assert!(insert(&"n".repeat(65), "third").is_err());
        assert!(insert("notes", "").is_err());
    }

    #[test]
    fn schema_accepts_a_short_final_chunk_and_rejects_oversized_chunks() {
        let root = TemporaryRoot::new();
        root.storage();
        let connection = root.connection();
        let insert = |plugin: &str, length: u64| {
            connection.execute(
                "INSERT INTO blob_chunk (plugin_id, hash, length, created_at)
                 VALUES (?1, ?2, ?3, 0)",
                params![plugin, format!("{length:064x}"), length],
            )
        };
        assert!(insert("demo.plugin", 1).is_ok());
        assert!(insert("demo.plugin", MAX_CHUNK_BYTES).is_ok());
        assert!(insert("demo.plugin", MAX_CHUNK_BYTES + 1).is_err());
    }

    #[test]
    fn chunks_are_content_addressed_per_plugin() {
        let root = TemporaryRoot::new();
        root.storage();
        let connection = root.connection();
        let insert = |plugin: &str| {
            connection.execute(
                "INSERT INTO blob_chunk (plugin_id, hash, length, created_at)
                 VALUES (?1, ?2, 4, 0)",
                params![plugin, "a".repeat(64)],
            )
        };
        assert!(insert("demo.plugin").is_ok());
        assert!(insert("demo.plugin").is_err());
        assert!(insert("another.plugin").is_ok());
    }

    #[test]
    fn quota_rows_default_to_the_ungranted_quota() {
        let root = TemporaryRoot::new();
        root.storage();
        let connection = root.connection();
        connection
            .execute(
                "INSERT INTO blob_quota (plugin_id, updated_at) VALUES ('demo.plugin', 0)",
                [],
            )
            .unwrap();
        let limit: u64 = connection
            .query_row(
                "SELECT limit_bytes FROM blob_quota WHERE plugin_id = 'demo.plugin'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(limit, DEFAULT_QUOTA_BYTES);
    }

    #[test]
    fn initialize_drops_expired_uploads_and_orphaned_temp_files() {
        let root = TemporaryRoot::new();
        root.storage();
        let connection = root.connection();
        let now = now();
        let upload = |id: &str, created_at: i64| {
            connection
                .execute(
                    "INSERT INTO blob_upload (id, plugin_id, namespace, key, created_at)
                     VALUES (?1, 'demo.plugin', 'notes', 'body', ?2)",
                    params![id, created_at],
                )
                .unwrap();
            fs::write(root.0.join("uploads").join(id), b"partial").unwrap();
        };
        upload("live", now);
        upload("expired", now - UPLOAD_TTL_SECONDS - 1);
        let orphan = root.0.join("uploads").join("orphan");
        fs::write(&orphan, b"partial").unwrap();
        drop(connection);

        root.storage();

        let connection = root.connection();
        let uploads: Vec<String> = connection
            .prepare("SELECT id FROM blob_upload")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(uploads, ["live"]);
        assert!(root.0.join("uploads").join("live").is_file());
        assert!(!root.0.join("uploads").join("expired").exists());
        assert!(!orphan.exists());
    }
}
