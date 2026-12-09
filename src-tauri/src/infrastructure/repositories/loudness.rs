use crate::domain::loudness::LoudnessDescriptor;
use crate::infrastructure::database::account_session;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use std::collections::HashMap;

pub const MAX_WINDOW_ITEMS: usize = 16;

pub struct LoudnessRepository;
impl LoudnessRepository {
    pub fn get(
        c: &Connection,
        bvid: &str,
        cid: i64,
    ) -> rusqlite::Result<Option<LoudnessDescriptor>> {
        let raw: Option<String> = c
            .query_row(
                "SELECT descriptor_json FROM loudness_cache WHERE bvid=?1 AND cid=?2",
                params![bvid, cid],
                |r| r.get(0),
            )
            .optional()?;
        let descriptor = raw
            .and_then(|v| serde_json::from_str::<LoudnessDescriptor>(&v).ok())
            .filter(|d| d.valid_for(bvid, cid));
        if descriptor.is_some() {
            c.execute(
                "UPDATE loudness_cache SET accessed_at=unixepoch() WHERE bvid=?1 AND cid=?2",
                params![bvid, cid],
            )?;
        }
        Ok(descriptor)
    }
    pub fn get_for_track_ids(
        c: &Connection,
        track_ids: &[String],
    ) -> rusqlite::Result<HashMap<String, LoudnessDescriptor>> {
        let track_ids = &track_ids[..track_ids.len().min(MAX_WINDOW_ITEMS)];
        if track_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let placeholders = vec!["?"; track_ids.len()].join(",");
        let mut statement = c.prepare(&format!(
            "SELECT t.id, s.bvid, s.cid, lc.descriptor_json FROM tracks t
             JOIN source_items s ON s.id=t.source_item_id AND s.provider='bilibili'
             JOIN loudness_cache lc ON lc.bvid=s.bvid AND lc.cid=s.cid
             WHERE t.id IN ({placeholders})"
        ))?;
        let mut rows = statement.query(params_from_iter(track_ids))?;
        let mut descriptors = HashMap::new();
        while let Some(row) = rows.next()? {
            if let Some(descriptor) = Self::read_descriptor(row, 1)? {
                descriptors.insert(row.get(0)?, descriptor);
            }
        }
        Ok(descriptors)
    }

    pub fn recent_achievable_lufs(
        c: &Connection,
        exclude_bvid: &str,
        exclude_cid: i64,
        limit: usize,
    ) -> rusqlite::Result<Vec<f64>> {
        let mut statement = c.prepare(
            "SELECT bvid,cid,descriptor_json FROM loudness_cache
             WHERE NOT (bvid=?1 AND cid=?2) ORDER BY accessed_at DESC,rowid DESC",
        )?;
        let mut rows = statement.query(params![exclude_bvid, exclude_cid])?;
        let mut samples = Vec::new();
        while samples.len() < limit {
            let Some(row) = rows.next()? else { break };
            if let Some(descriptor) = Self::read_descriptor(row, 0)? {
                samples.push(descriptor.achievable_lufs());
            }
        }
        Ok(samples)
    }

    fn read_descriptor(
        row: &rusqlite::Row<'_>,
        offset: usize,
    ) -> rusqlite::Result<Option<LoudnessDescriptor>> {
        let bvid: String = row.get(offset)?;
        let cid = row.get(offset + 1)?;
        let raw: String = row.get(offset + 2)?;
        Ok(serde_json::from_str::<LoudnessDescriptor>(&raw)
            .ok()
            .filter(|d| d.valid_for(&bvid, cid)))
    }

    pub fn save_for_session(
        c: &Connection,
        expected_session: &str,
        descriptor: &LoudnessDescriptor,
    ) -> rusqlite::Result<()> {
        if account_session(c)? != expected_session
            || !descriptor.valid_for(&descriptor.bvid, descriptor.cid)
        {
            return Ok(());
        }
        let json = serde_json::to_string(descriptor).map_err(|_| rusqlite::Error::InvalidQuery)?;
        c.execute("INSERT INTO loudness_cache(bvid,cid,descriptor_json) VALUES(?1,?2,?3) ON CONFLICT(bvid,cid) DO UPDATE SET descriptor_json=excluded.descriptor_json,accessed_at=unixepoch()",params![descriptor.bvid,descriptor.cid,json])?;
        c.execute("DELETE FROM loudness_cache WHERE rowid NOT IN (SELECT rowid FROM loudness_cache ORDER BY accessed_at DESC,rowid DESC LIMIT 2000)",[])?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_is_optional_bounded_and_isolated_by_video_part() {
        let c = Connection::open_in_memory().unwrap();
        crate::infrastructure::migrations::migrate(&c).unwrap();
        let session = account_session(&c).unwrap();
        assert!(LoudnessRepository::get(&c, "BVtest", 1).unwrap().is_none());
        for cid in 1..=2001 {
            let d = LoudnessDescriptor::from_volume(
                "BVtest",
                cid,
                &serde_json::json!({"measured_i":-12.0}),
            )
            .unwrap();
            LoudnessRepository::save_for_session(&c, &session, &d).unwrap();
        }
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM loudness_cache", [], |r| r
                .get::<_, u32>(0))
                .unwrap(),
            2000
        );
        assert!(LoudnessRepository::get(&c, "BVtest", 1).unwrap().is_none());
        assert_eq!(
            LoudnessRepository::get(&c, "BVtest", 2001)
                .unwrap()
                .unwrap()
                .gain_db(),
            -7.0
        );
        c.execute(
            "UPDATE loudness_cache SET descriptor_json='{}' WHERE cid=2001",
            [],
        )
        .unwrap();
        assert!(
            LoudnessRepository::get(&c, "BVtest", 2001)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn completed_source_updates_only_its_original_account_session() {
        let original = Connection::open_in_memory().unwrap();
        let current = Connection::open_in_memory().unwrap();
        crate::infrastructure::migrations::migrate(&current).unwrap();
        let descriptor =
            LoudnessDescriptor::from_volume("BVtest", 3, &serde_json::json!({"measured_i": -12.0}))
                .unwrap();
        LoudnessRepository::save_for_session(
            &current,
            &account_session(&original).unwrap(),
            &descriptor,
        )
        .unwrap();
        assert!(
            LoudnessRepository::get(&current, "BVtest", 3)
                .unwrap()
                .is_none()
        );
        LoudnessRepository::save_for_session(
            &current,
            &account_session(&current).unwrap(),
            &descriptor,
        )
        .unwrap();
        assert!(
            LoudnessRepository::get(&current, "BVtest", 3)
                .unwrap()
                .is_some()
        );
    }
}
