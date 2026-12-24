use std::path::Path;

/// File types Frame adds to the library unless a folder has its own list.
pub const VIDEO_EXTS: &[&str] = &[
    "mkv", "mp4", "m4v", "mov", "avi", "wmv", "webm", "ts", "m2ts", "mpg", "mpeg", "flv", "ogv",
];

/// Video-like files Frame does not add by itself. A scan reports them so a
/// missing title has a visible reason, and a folder can opt in to any of them.
pub const UNSUPPORTED_EXTS: &[&str] = &[
    "3gp", "asf", "divx", "f4v", "img", "iso", "m2v", "mts", "mxf", "ogm", "rm", "rmvb", "vob",
];

pub const SUBTITLE_EXTS: &[&str] = &["srt", "ass", "ssa", "vtt"];

/// Folders Windows keeps for itself; they never hold a user's media.
pub(crate) const SYSTEM_DIRS: &[&str] = &["$recycle.bin", "system volume information"];

pub fn extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
}

pub fn is_video(path: &Path) -> bool {
    extension(path).is_some_and(|ext| VIDEO_EXTS.contains(&ext.as_str()))
}

pub fn is_subtitle(path: &Path) -> bool {
    extension(path).is_some_and(|ext| SUBTITLE_EXTS.contains(&ext.as_str()))
}

/// Lower-cased file stem, the form every sidecar comparison uses.
pub(crate) fn stem(path: &Path) -> Option<String> {
    path.file_stem()
        .and_then(|value| value.to_str())
        .map(str::to_lowercase)
}
