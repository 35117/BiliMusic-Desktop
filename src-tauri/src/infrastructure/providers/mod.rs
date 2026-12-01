pub mod bilibili;
pub(crate) mod domestic_music;
#[cfg(any(not(feature = "external-desktop-plugins"), test))]
pub mod hot_search;
pub mod lrclib;
pub mod music_catalog;
pub mod netease;
mod qrc_codec;
