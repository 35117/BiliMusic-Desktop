-- Local catalog cache. It deliberately has no bookmark FK or sync triggers.
CREATE TABLE IF NOT EXISTS collection_snapshots (
    reference TEXT PRIMARY KEY NOT NULL,
    snapshot TEXT NOT NULL
);
