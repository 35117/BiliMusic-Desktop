-- Device-local companion data. Keep upstream URLs and credentials out of SQLite.
CREATE TABLE IF NOT EXISTS offline_subtitles (
    bvid TEXT NOT NULL,
    cid INTEGER NOT NULL,
    language TEXT NOT NULL,
    language_key TEXT NOT NULL,
    label TEXT NOT NULL,
    ai INTEGER NOT NULL,
    lines_json TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (bvid, cid, language)
) WITHOUT ROWID;
