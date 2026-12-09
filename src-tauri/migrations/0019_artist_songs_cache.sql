CREATE TABLE IF NOT EXISTS artist_songs_cache (
    artist_key TEXT PRIMARY KEY,
    artist_name TEXT NOT NULL,
    lexicon_version TEXT NOT NULL,
    songs_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
