//! Embedded tags for downloaded audio.
//!
//! Downloads keep the source container, so the writer only fills the tag that
//! container already carries: FLAC gets Vorbis comments, MP4 audio gets an
//! `ilst`, and MP3 gets ID3v2. Containers without a portable tag (video MP4,
//! raw AAC) are skipped instead of being renamed or remuxed, and FLAC packed in
//! MP4 is skipped too because rewriting that combination is not safe.
//!
//! Writing is best effort: the caller keeps the file when this fails, because a
//! download without tags is still usable.

use lofty::config::WriteOptions;
use lofty::picture::{Picture, PictureType};
use lofty::tag::{Accessor, Tag, TagExt, TagType};
use std::path::{Path, PathBuf};

/// Cover bytes fetched from the track metadata before the download finishes.
pub struct Cover {
    pub data: Vec<u8>,
}

/// The values written into a downloaded file's embedded tag.
pub struct TrackTags {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub comment: Option<String>,
    pub cover: Option<Cover>,
}

/// Writes `tags` into the file at `path`, which carries `extension`.
///
/// The extension is explicit because the write happens on a temporary
/// `.part` file whose own extension says nothing about the container.
/// Returns `Ok(false)` when the container has no tag this app writes.
///
/// The rewrite is applied to a staged copy that is read back and only then
/// swapped in. `lofty` edits the container in place, so a failure halfway
/// through would otherwise leave a truncated `.part` file that the download
/// still renames over its target. When this returns an error the original file
/// is untouched, and a download without tags stays usable.
pub fn write(path: &Path, extension: &str, tags: &TrackTags) -> Result<bool, String> {
    let Some(tag_type) = tag_type_for(extension) else {
        return Ok(false);
    };
    let mut tag = Tag::new(tag_type);
    tag.set_title(tags.title.trim().to_owned());
    if let Some(artist) = clean(tags.artist.as_deref()) {
        tag.set_artist(artist);
    }
    if let Some(album) = clean(tags.album.as_deref()) {
        tag.set_album(album);
    }
    if let Some(comment) = clean(tags.comment.as_deref()) {
        tag.set_comment(comment);
    }
    if let Some(cover) = &tags.cover {
        // Unsupported image formats (WebP, for example) drop the cover only.
        let mut reader = cover.data.as_slice();
        if let Ok(mut picture) = Picture::from_reader(&mut reader) {
            picture.set_pic_type(PictureType::CoverFront);
            tag.push_picture(picture);
        }
    }
    let staged = staged_path(path);
    let result = (|| -> Result<(), String> {
        std::fs::copy(path, &staged).map_err(|error| error.to_string())?;
        tag.save_to_path(&staged, WriteOptions::default())
            .map_err(|error| error.to_string())?;
        verify(&staged, tag_type, tags)?;
        replace(path, &staged)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    result.map(|()| true)
}

/// Sibling path the tagged copy is assembled in before it replaces the original.
fn staged_path(path: &Path) -> PathBuf {
    sibling(path, ".tagging")
}

/// Reads the rewritten file back so a container the writer damaged is never
/// swapped in as if it were valid.
fn verify(path: &Path, tag_type: TagType, expected: &TrackTags) -> Result<(), String> {
    use lofty::file::TaggedFileExt;
    use lofty::probe::Probe;
    let file = Probe::open(path)
        .map_err(|error| error.to_string())?
        .guess_file_type()
        .map_err(|error| error.to_string())?
        .read()
        .map_err(|error| error.to_string())?;
    let tag = file
        .tag(tag_type)
        .or_else(|| file.primary_tag())
        .ok_or_else(|| "标签写入后无法读回".to_owned())?;
    let title = expected.title.trim();
    if !title.is_empty() && tag.title().as_deref() != Some(title) {
        return Err("标签写入后歌名不一致".to_owned());
    }
    if let Some(artist) = clean(expected.artist.as_deref())
        && tag.artist().as_deref() != Some(artist.as_str())
    {
        return Err("标签写入后歌手不一致".to_owned());
    }
    if let Some(album) = clean(expected.album.as_deref())
        && tag.album().as_deref() != Some(album.as_str())
    {
        return Err("标签写入后专辑不一致".to_owned());
    }
    Ok(())
}

/// Swaps the verified copy in. Windows cannot rename over an existing file, so
/// the original is parked first and restored if the swap fails.
fn replace(path: &Path, staged: &Path) -> Result<(), String> {
    let backup = sibling(path, ".tagging-backup");
    std::fs::rename(path, &backup).map_err(|error| error.to_string())?;
    match std::fs::rename(staged, path) {
        Ok(()) => {
            let _ = std::fs::remove_file(&backup);
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::rename(&backup, path);
            Err(error.to_string())
        }
    }
}

/// Appends `suffix` to the file name, keeping it next to the original so the
/// renames stay on one filesystem.
fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// Whether a downloaded container gets an embedded tag at all.
pub fn supported(extension: &str) -> bool {
    tag_type_for(extension).is_some()
}

/// Maps a downloaded container to the tag third-party players read.
fn tag_type_for(extension: &str) -> Option<TagType> {
    match extension.to_ascii_lowercase().as_str() {
        "flac" => Some(TagType::VorbisComments),
        "m4a" => Some(TagType::Mp4Ilst),
        "mp3" => Some(TagType::Id3v2),
        _ => None,
    }
}

fn clean(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(title: &str) -> TrackTags {
        TrackTags {
            title: title.to_owned(),
            artist: None,
            album: None,
            comment: None,
            cover: None,
        }
    }

    #[test]
    fn containers_map_to_the_tag_third_party_players_read() {
        assert_eq!(tag_type_for("flac"), Some(TagType::VorbisComments));
        assert_eq!(tag_type_for("m4a"), Some(TagType::Mp4Ilst));
        assert_eq!(tag_type_for("MP3"), Some(TagType::Id3v2));
        for skipped in ["mp4", "aac", "wav", ""] {
            assert_eq!(tag_type_for(skipped), None, "{skipped}");
        }
    }

    #[test]
    fn skipped_containers_keep_the_downloaded_bytes() {
        let path =
            std::env::temp_dir().join(format!("bilimusic-tags-{}.aac", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"raw audio bytes").unwrap();
        let written = write(&path, "aac", &tags("歌名")).unwrap();
        assert!(!written);
        assert_eq!(std::fs::read(&path).unwrap(), b"raw audio bytes");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn failed_rewrite_keeps_the_downloaded_bytes() {
        let path =
            std::env::temp_dir().join(format!("bilimusic-tags-{}.m4a", uuid::Uuid::new_v4()));
        let original = b"not an mp4 container".to_vec();
        std::fs::write(&path, &original).unwrap();
        let error = write(&path, "m4a", &tags("歌名")).unwrap_err();
        assert!(!error.is_empty());
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(!staged_path(&path).exists());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn blank_optional_fields_are_not_written() {
        assert_eq!(clean(Some("  歌名 ")), Some("歌名".into()));
        assert_eq!(clean(Some("   ")), None);
        assert_eq!(clean(None), None);
    }

    /// A minimal FLAC container: STREAMINFO plus a placeholder frame. It covers
    /// the metadata rewrite without committing real audio; decoding that audio is
    /// outside this test's scope.
    fn minimal_flac() -> Vec<u8> {
        let mut file = b"fLaC".to_vec();
        file.push(0x80); // last metadata block, STREAMINFO
        file.extend_from_slice(&[0, 0, 34]);
        file.extend_from_slice(&4096u16.to_be_bytes()); // min block size
        file.extend_from_slice(&4096u16.to_be_bytes()); // max block size
        file.extend_from_slice(&[0; 6]); // min/max frame size
        let packed: u64 = (44_100u64 << 44) | (1u64 << 41) | (15u64 << 36) | 44_100u64;
        file.extend_from_slice(&packed.to_be_bytes()); // rate, channels, depth, samples
        file.extend_from_slice(&[0; 16]); // MD5
        file.extend_from_slice(&[0xff, 0xf8, 0x69, 0x08, 0x00, 0x00]);
        file
    }

    fn fixture_cover() -> Cover {
        Cover {
            data: include_bytes!("../../tests/fixtures/tag-cover.png").to_vec(),
        }
    }

    #[test]
    fn flac_container_keeps_title_artist_album_and_cover() {
        use lofty::file::TaggedFileExt;
        use lofty::probe::Probe;

        let directory =
            std::env::temp_dir().join(format!("bilimusic-tags-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join("sample.flac");
        std::fs::write(&path, minimal_flac()).unwrap();

        let written = write(
            &path,
            "flac",
            &TrackTags {
                title: "  晴天  ".into(),
                artist: Some("周杰伦".into()),
                album: Some("叶惠美".into()),
                comment: Some("BiliMusic · BV1test".into()),
                cover: Some(fixture_cover()),
            },
        )
        .unwrap();
        assert!(written);

        let tagged = Probe::open(&path).unwrap().read().unwrap();
        let tag = tagged.primary_tag().expect("tag");
        assert_eq!(tag.title().as_deref(), Some("晴天"));
        assert_eq!(tag.artist().as_deref(), Some("周杰伦"));
        assert_eq!(tag.album().as_deref(), Some("叶惠美"));
        assert_eq!(tag.comment().as_deref(), Some("BiliMusic · BV1test"));
        let pictures = tag.pictures();
        assert_eq!(pictures.len(), 1);
        assert_eq!(pictures[0].pic_type(), PictureType::CoverFront);
        let _ = std::fs::remove_dir_all(&directory);
    }

    /// Container rewrite on files from a real encoder, both containers the
    /// download can produce.
    #[test]
    #[ignore = "requires BILIMUSIC_FFMPEG test executable"]
    fn real_encoded_containers_read_back_after_tagging() {
        use lofty::file::TaggedFileExt;
        use lofty::probe::Probe;

        let ffmpeg = std::env::var("BILIMUSIC_FFMPEG").expect("set BILIMUSIC_FFMPEG");
        let directory =
            std::env::temp_dir().join(format!("bilimusic-tags-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        for (name, codec) in [("sample.flac", "flac"), ("sample.m4a", "aac")] {
            let path = directory.join(name);
            let output = std::process::Command::new(&ffmpeg)
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=997:duration=1",
                    "-ar",
                    "44100",
                    "-c:a",
                    codec,
                    "-y",
                ])
                .arg(&path)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let extension = path.extension().unwrap().to_str().unwrap();
            let written = write(
                &path,
                extension,
                &TrackTags {
                    title: "晴天".into(),
                    artist: Some("周杰伦".into()),
                    album: Some("叶惠美".into()),
                    comment: Some("BiliMusic · BV1test".into()),
                    cover: Some(fixture_cover()),
                },
            )
            .unwrap();
            assert!(written, "{name}");

            let tagged = Probe::open(&path).unwrap().read().unwrap();
            let tag = tagged.primary_tag().expect(name);
            assert_eq!(tag.title().as_deref(), Some("晴天"), "{name}");
            assert_eq!(tag.artist().as_deref(), Some("周杰伦"), "{name}");
            assert_eq!(tag.pictures().len(), 1, "{name}");
        }
        let _ = std::fs::remove_dir_all(&directory);
    }
}
