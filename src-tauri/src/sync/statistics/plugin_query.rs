use super::{Bucket, Seconds};
use ring::digest::{Context, SHA256};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const DAY_MS: i64 = 86_400_000;
const SYNC_OFFSET_MS: i64 = 28_800_000;
const MAX_TIMESTAMP: i64 = 253_402_185_599_999;
const MAX_NUMBER: f64 = 9_007_199_254_740_991.0;
const PAGE_SIZE: usize = 50;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Dimension {
    Summary,
    Day,
    Track,
    Artist,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PluginQuery {
    start_ms: i64,
    end_ms: i64,
    dimension: Dimension,
    cursor: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PluginQueryError {
    Invalid,
    MissingHistory,
    StaleCursor,
    Limit,
    Database,
}

impl From<rusqlite::Error> for PluginQueryError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Database
    }
}

type Result<T> = std::result::Result<T, PluginQueryError>;

struct CalendarRange {
    start_ms: i64,
    end_ms: i64,
    first_day: String,
    last_day: String,
}

impl CalendarRange {
    fn new(connection: &Connection, query: &PluginQuery) -> Result<Self> {
        if query.start_ms < 0 || query.end_ms <= query.start_ms || query.end_ms > MAX_TIMESTAMP {
            return Err(PluginQueryError::Invalid);
        }
        let midnight = |at| ((at + SYNC_OFFSET_MS) / DAY_MS) * DAY_MS - SYNC_OFFSET_MS;
        let start_ms = midnight(query.start_ms);
        let end_ms = midnight(query.end_ms - 1) + DAY_MS;
        let (first_day, last_day): (String, String) = connection.query_row(
            "SELECT date(?1,'unixepoch','+8 hours'),date(?2,'unixepoch','+8 hours')",
            [start_ms / 1000, (end_ms - DAY_MS) / 1000],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(Self {
            start_ms,
            end_ms,
            first_day,
            last_day,
        })
    }

    fn includes(&self, day: &str) -> bool {
        self.first_day.as_str() <= day && day <= self.last_day.as_str()
    }
}

#[derive(Clone, Copy, Default)]
struct Totals {
    seconds: f64,
    plays: f64,
    unknown_plays: bool,
}

impl Totals {
    fn add(&mut self, seconds: f64, plays: Option<f64>) {
        self.seconds += seconds;
        if let Some(plays) = plays {
            self.plays += plays;
        } else {
            self.unknown_plays = true;
        }
    }

    fn merge(&mut self, item: Self) {
        self.seconds += item.seconds;
        self.plays += item.plays;
        self.unknown_plays |= item.unknown_plays;
    }
}

struct Row {
    id: String,
    label: Option<String>,
    counts: Totals,
}

fn count(map: &Seconds, key: &str, known: bool) -> Option<f64> {
    known.then(|| map.get(key).copied().unwrap_or_default())
}

fn same_elapsed(left: f64, right: f64, samples: usize) -> bool {
    // A synced bucket rounds its elapsed fields independently to milliseconds.
    (left - right).abs() <= samples.max(1) as f64 * 0.001
}

fn summarize(bucket: &Bucket, range: &CalendarRange, days: &mut BTreeMap<String, Totals>) {
    let known = bucket.month != "baseline"
        && bucket.plays.values().sum::<f64>() == bucket.day_plays.values().sum::<f64>();
    for (day, &seconds) in &bucket.days {
        if range.includes(day) && (seconds > 0.0 || bucket.day_plays.contains_key(day)) {
            days.entry(day.clone())
                .or_default()
                .add(seconds, count(&bucket.day_plays, day, known));
        }
    }
}

fn tracks_for_range(
    bucket: &Bucket,
    range: &CalendarRange,
    tracks: &mut BTreeMap<String, Totals>,
) -> Result<()> {
    let observed = |day: &str, seconds: f64| seconds > 0.0 || bucket.day_plays.contains_key(day);
    let selected: Vec<_> = bucket
        .days
        .iter()
        .filter(|(day, seconds)| observed(day, **seconds) && range.includes(day))
        .collect();
    if selected.is_empty() {
        return Ok(());
    }
    let known = bucket.month != "baseline"
        && bucket.plays.values().sum::<f64>() == bucket.day_plays.values().sum::<f64>();
    let elapsed: f64 = selected.iter().map(|(_, seconds)| **seconds).sum();
    if selected.len()
        == bucket
            .days
            .iter()
            .filter(|(day, seconds)| observed(day, **seconds))
            .count()
        && !bucket.tracks.is_empty()
        && same_elapsed(elapsed, bucket.tracks.values().sum(), bucket.tracks.len())
    {
        for (id, &seconds) in &bucket.tracks {
            if seconds > 0.0 || bucket.plays.contains_key(id) {
                tracks
                    .entry(id.clone())
                    .or_default()
                    .add(seconds, count(&bucket.plays, id, known));
            }
        }
        return Ok(());
    }
    for (day, &seconds) in selected {
        let daily = bucket
            .daily
            .get(day)
            .filter(|daily| {
                !daily.is_empty() && same_elapsed(seconds, daily.values().sum(), daily.len())
            })
            .ok_or(PluginQueryError::MissingHistory)?;
        let daily_plays = bucket.daily_plays.get(day);
        let precise_plays = known
            && daily_plays.map_or(0.0, |counts| counts.values().sum())
                == bucket.day_plays.get(day).copied().unwrap_or_default();
        for (id, &seconds) in daily {
            if seconds > 0.0 || daily_plays.is_some_and(|counts| counts.contains_key(id)) {
                let plays = precise_plays.then(|| {
                    daily_plays
                        .and_then(|counts| counts.get(id))
                        .copied()
                        .unwrap_or_default()
                });
                tracks.entry(id.clone()).or_default().add(seconds, plays);
            }
        }
    }
    Ok(())
}

fn legacy(connection: &Connection, uid: &str) -> Result<Bucket> {
    let mut bucket = Bucket {
        month: "baseline".into(),
        uid: uid.into(),
        ..Bucket::default()
    };
    for (sql, output) in [
        ("SELECT day,seconds FROM listening_days", &mut bucket.days),
        (
            "SELECT track_id,seconds FROM listening_totals",
            &mut bucket.tracks,
        ),
    ] {
        let mut statement = connection.prepare(sql)?;
        for row in statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
            let (id, seconds) = row?;
            output.insert(id, seconds);
        }
    }
    let mut statement = connection.prepare("SELECT day,track_id,seconds FROM listening_daily")?;
    for row in statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
    })? {
        let (day, id, seconds) = row?;
        bucket.daily.entry(day).or_default().insert(id, seconds);
    }
    Ok(bucket)
}

fn visit_buckets(
    connection: &Connection,
    uid: &str,
    range: &CalendarRange,
    mut visit: impl FnMut(Bucket) -> Result<()>,
) -> Result<()> {
    let initialized: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='listening_buckets')",
        [], |row| row.get(0),
    )?;
    if !initialized {
        return visit(legacy(connection, uid)?);
    }
    let migrated: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM listening_meta WHERE key='migrated')",
        [],
        |row| row.get(0),
    )?;
    if !migrated {
        visit(legacy(connection, uid)?)?;
    }
    let mut statement = connection.prepare(
        "SELECT json FROM listening_buckets WHERE (month='baseline' AND ?3)
         OR month BETWEEN ?1 AND ?2 ORDER BY month, source",
    )?;
    let rows = statement.query_map(
        params![&range.first_day[..7], &range.last_day[..7], migrated],
        |row| row.get::<_, String>(0),
    )?;
    for row in rows {
        let bucket: Bucket = serde_json::from_str(&row?).map_err(|_| PluginQueryError::Database)?;
        if bucket.uid == uid {
            visit(bucket)?;
        }
    }
    Ok(())
}

fn track_rows(
    connection: &Connection,
    track: BTreeMap<String, Totals>,
    historical_names: BTreeMap<String, (String, String)>,
    dimension: Dimension,
) -> Result<Vec<Row>> {
    let mut artist = BTreeMap::<String, Totals>::new();
    let mut rows = Vec::new();
    let mut metadata = connection.prepare(
        "SELECT COALESCE(NULLIF(m.title,''),t.title),COALESCE(NULLIF(m.artist,''),t.artist,'')
         FROM tracks t LEFT JOIN metadata_overrides m ON m.track_id=t.id WHERE t.id=?1",
    )?;
    for (id, counts) in track {
        let current: Option<(String, String)> = metadata
            .query_row([&id], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        let (title, name) = current
            .or_else(|| historical_names.get(&id).cloned())
            .unwrap_or_default();
        if dimension == Dimension::Track {
            rows.push(Row {
                id: opaque_id("track", &id),
                label: (!title.is_empty()).then(|| title.chars().take(512).collect()),
                counts,
            });
        } else {
            artist
                .entry(name.trim().to_owned())
                .or_default()
                .merge(counts);
        }
    }
    rows.extend(artist.into_iter().map(|(name, counts)| Row {
        id: if name.is_empty() {
            "artist:unknown".into()
        } else {
            opaque_id("artist", &name)
        },
        label: (!name.is_empty()).then(|| name.chars().take(512).collect()),
        counts,
    }));
    rows.sort_by(|a, b| {
        b.counts
            .seconds
            .total_cmp(&a.counts.seconds)
            .then(a.id.cmp(&b.id))
    });
    Ok(rows)
}

fn hex(value: &[u8]) -> String {
    value.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn opaque_id(kind: &str, value: &str) -> String {
    let hash = ring::digest::digest(&SHA256, value.as_bytes());
    format!("{kind}:{}", hex(&hash.as_ref()[..16]))
}

fn page_revision(query: &PluginQuery, owner: &str, rows: &[Row]) -> String {
    let mut digest = Context::new(&SHA256);
    digest.update(owner.as_bytes());
    digest.update(&query.start_ms.to_le_bytes());
    digest.update(&query.end_ms.to_le_bytes());
    digest.update(&[query.dimension as u8]);
    for row in rows {
        digest.update(&(row.id.len() as u64).to_le_bytes());
        digest.update(row.id.as_bytes());
        let label = row.label.as_deref().unwrap_or_default();
        digest.update(&(label.len() as u64).to_le_bytes());
        digest.update(label.as_bytes());
        digest.update(&row.counts.seconds.to_le_bytes());
        digest.update(&row.counts.plays.to_le_bytes());
        digest.update(&[u8::from(row.counts.unknown_plays)]);
    }
    hex(&digest.finish().as_ref()[..16])
}

fn output_number(value: f64) -> Result<u64> {
    let rounded = value.round();
    if !(0.0..=MAX_NUMBER).contains(&rounded) {
        return Err(PluginQueryError::Limit);
    }
    Ok(rounded as u64)
}

pub(crate) fn query_plugin(
    connection: &Connection,
    uid: &str,
    owner: &str,
    query: PluginQuery,
) -> Result<Value> {
    let range = CalendarRange::new(connection, &query)?;
    let mut days = BTreeMap::new();
    let mut tracks = BTreeMap::new();
    let mut names = BTreeMap::new();
    visit_buckets(connection, uid, &range, |bucket| {
        match query.dimension {
            Dimension::Summary | Dimension::Day => summarize(&bucket, &range, &mut days),
            Dimension::Track | Dimension::Artist => {
                tracks_for_range(&bucket, &range, &mut tracks)?;
                names.extend(bucket.names);
            }
        }
        Ok(())
    })?;
    let rows = match query.dimension {
        Dimension::Summary => {
            let mut counts = Totals::default();
            for day in days.into_values() {
                counts.merge(day);
            }
            vec![Row {
                id: "summary".into(),
                label: None,
                counts,
            }]
        }
        Dimension::Day => days
            .into_iter()
            .map(|(id, counts)| Row {
                id,
                label: None,
                counts,
            })
            .collect(),
        Dimension::Track | Dimension::Artist => {
            track_rows(connection, tracks, names, query.dimension)?
        }
    };
    let revision = page_revision(&query, owner, &rows);
    let offset = if let Some(cursor) = &query.cursor {
        let (offset, saved) = cursor.split_once(':').ok_or(PluginQueryError::Invalid)?;
        if saved != revision {
            return Err(PluginQueryError::StaleCursor);
        }
        offset
            .parse::<usize>()
            .ok()
            .filter(|offset| *offset < rows.len())
            .ok_or(PluginQueryError::Invalid)?
    } else {
        0
    };
    let items: Result<Vec<_>> = rows.into_iter().skip(offset).take(PAGE_SIZE + 1).map(|row| {
        let mut result = json!({
            "id": row.id,
            "plays": if row.counts.unknown_plays {None} else {Some(output_number(row.counts.plays)?)},
            "durationMs": output_number(row.counts.seconds * 1000.0)?,
        });
        if let Some(label) = row.label { result["label"] = json!(label); }
        Ok(result)
    }).collect();
    let mut items = items?;
    let next = (items.len() > PAGE_SIZE).then(|| format!("{}:{revision}", offset + PAGE_SIZE));
    items.truncate(PAGE_SIZE);
    let mut result = json!({"items": items, "coverage": {
        "timezone": "Asia/Shanghai", "precision": "day", "startMs": range.start_ms, "endMs": range.end_ms
    }});
    if let Some(next) = next {
        result["next"] = json!(next);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE listening_buckets (source TEXT, month TEXT, json TEXT);
             CREATE TABLE listening_meta (key TEXT, value TEXT);
             INSERT INTO listening_meta VALUES ('migrated','1');
             CREATE TABLE tracks (id TEXT PRIMARY KEY, title TEXT, artist TEXT);
             CREATE TABLE metadata_overrides (track_id TEXT PRIMARY KEY, title TEXT, artist TEXT);
             INSERT INTO tracks VALUES ('a','First','Recorder');
             INSERT INTO metadata_overrides VALUES ('a','Changed','Local Artist');",
            )
            .unwrap();
        connection
    }

    fn insert(connection: &Connection, bucket: Bucket) {
        connection
            .execute(
                "INSERT INTO listening_buckets VALUES (?1,?2,?3)",
                params![
                    bucket.source,
                    bucket.month,
                    serde_json::to_string(&bucket).unwrap()
                ],
            )
            .unwrap();
    }

    fn midnight(connection: &Connection, day: &str) -> i64 {
        connection
            .query_row("SELECT unixepoch(?1,'-8 hours')*1000", [day], |row| {
                row.get(0)
            })
            .unwrap()
    }

    fn window(
        connection: &Connection,
        first: &str,
        after: &str,
        dimension: Dimension,
    ) -> PluginQuery {
        PluginQuery {
            start_ms: midnight(connection, first),
            end_ms: midnight(connection, after),
            dimension,
            cursor: None,
        }
    }

    fn monthly() -> Bucket {
        Bucket {
            month: "2025-02".into(),
            source: "test".into(),
            uid: "current".into(),
            tracks: [("a".into(), 600.0), ("b".into(), 200.0)].into(),
            days: [("2025-02-01".into(), 450.0), ("2025-02-02".into(), 350.0)].into(),
            plays: [("a".into(), 3.0), ("b".into(), 2.0)].into(),
            day_plays: [("2025-02-01".into(), 2.0), ("2025-02-02".into(), 3.0)].into(),
            daily: [(
                "2025-02-01".into(),
                [("a".into(), 325.0), ("b".into(), 125.0)].into(),
            )]
            .into(),
            daily_plays: [(
                "2025-02-01".into(),
                [("a".into(), 1.0), ("b".into(), 1.0)].into(),
            )]
            .into(),
            names: [("b".into(), ("Historical".into(), "Local Artist".into()))].into(),
            ..Bucket::default()
        }
    }

    #[test]
    fn aggregate_all_dimensions_from_account_data_and_scope_out_other_profiles() {
        let connection = database();
        insert(&connection, monthly());
        let foreign = Bucket {
            uid: "other".into(),
            source: "private-source".into(),
            ..monthly()
        };
        insert(&connection, foreign);
        let run = |dimension| {
            query_plugin(
                &connection,
                "current",
                "actor",
                window(&connection, "2025-02-01", "2025-02-03", dimension),
            )
            .unwrap()
        };
        let summary = run(Dimension::Summary);
        assert_eq!(
            summary["items"][0],
            json!({"id":"summary","plays":5,"durationMs":800000})
        );
        let days = run(Dimension::Day);
        assert_eq!(
            days["items"],
            json!([
                {"id":"2025-02-01","plays":2,"durationMs":450000},
                {"id":"2025-02-02","plays":3,"durationMs":350000},
            ])
        );
        let tracks = run(Dimension::Track);
        assert_eq!(tracks["items"][0]["label"], "Changed");
        assert_eq!(tracks["items"][0]["plays"], 3);
        assert_eq!(tracks["items"][1]["label"], "Historical");
        assert_eq!(tracks["items"][1]["plays"], 2);
        let artists = run(Dimension::Artist);
        assert_eq!(artists["items"][0]["label"], "Local Artist");
        assert_eq!(artists["items"][0]["plays"], 5);
        assert_eq!(artists["items"][0]["durationMs"], 800000);
        assert!(!summary.to_string().contains("current"));
        assert!(!tracks.to_string().contains("private-source"));
        assert!(!tracks.to_string().contains("\"id\":\"a\""));
    }

    #[test]
    fn reports_effective_day_boundaries_and_refuses_unavailable_partial_archives() {
        let connection = database();
        insert(&connection, monthly());
        let mut query = window(&connection, "2025-02-01", "2025-02-02", Dimension::Track);
        let effective_start = query.start_ms;
        let effective_end = query.end_ms;
        query.start_ms += 1000;
        query.end_ms -= 1;
        let report = query_plugin(&connection, "current", "actor", query).unwrap();
        assert_eq!(
            report["coverage"],
            json!({"timezone":"Asia/Shanghai","precision":"day","startMs":effective_start,"endMs":effective_end})
        );
        assert_eq!(report["items"][0]["durationMs"], 325000);
        assert_eq!(report["items"][0]["plays"], 1);
        let archived = window(&connection, "2025-02-02", "2025-02-03", Dimension::Artist);
        assert_eq!(
            query_plugin(&connection, "current", "actor", archived),
            Err(PluginQueryError::MissingHistory)
        );
        let day = window(&connection, "2025-02-02", "2025-02-03", Dimension::Day);
        let report = query_plugin(&connection, "current", "actor", day).unwrap();
        assert_eq!(report["items"][0]["plays"], 3);
    }

    #[test]
    fn immutable_baseline_does_not_fabricate_play_counts_or_write_legacy_tables() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE listening_days (day TEXT, seconds REAL);
             CREATE TABLE listening_totals (track_id TEXT, seconds REAL);
             CREATE TABLE listening_daily (day TEXT, track_id TEXT, seconds REAL);
             INSERT INTO listening_days VALUES ('2025-02-01',12);
             INSERT INTO listening_totals VALUES ('legacy-track',12);",
            )
            .unwrap();
        let query = window(&connection, "2025-02-01", "2025-02-02", Dimension::Summary);
        let report = query_plugin(&connection, "current", "actor", query).unwrap();
        assert_eq!(
            report["items"][0],
            json!({"id":"summary","plays":null,"durationMs":12000})
        );
        let initialized: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='listening_buckets')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!initialized);
    }

    #[test]
    fn pagination_binds_cursor_to_snapshot_scope_and_query() {
        let connection = database();
        let bucket = Bucket {
            tracks: (0..51).map(|i| (format!("track-{i}"), 1.0)).collect(),
            days: [("2025-02-01".into(), 51.0)].into(),
            plays: Seconds::new(),
            day_plays: Seconds::new(),
            ..monthly()
        };
        insert(&connection, bucket);
        let run = |owner: &str, cursor: Option<String>| {
            let mut query = window(&connection, "2025-02-01", "2025-02-02", Dimension::Track);
            query.cursor = cursor;
            query_plugin(&connection, "current", owner, query)
        };
        let first = run("actor", None).unwrap();
        assert_eq!(first["items"].as_array().unwrap().len(), 50);
        let next = first["next"].as_str().unwrap().to_owned();
        let final_page = run("actor", Some(next.clone())).unwrap();
        assert_eq!(final_page["items"].as_array().unwrap().len(), 1);
        assert!(final_page.get("next").is_none());
        assert_eq!(
            run("other", Some(next.clone())),
            Err(PluginQueryError::StaleCursor)
        );
        connection
            .execute("INSERT INTO tracks VALUES ('track-1','Updated','')", [])
            .unwrap();
        assert_eq!(run("actor", Some(next)), Err(PluginQueryError::StaleCursor));
    }
}
