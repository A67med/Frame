use crate::fingerprint::{fingerprint, is_online_only};
use crate::media::{extension, SYSTEM_DIRS, UNSUPPORTED_EXTS, VIDEO_EXTS};
use crate::sidecar::{nfo_modified_ms, Folder};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::Metadata;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use walkdir::{DirEntry, WalkDir};

/// Skipped files and problems listed one by one; the counts stay exact beyond it.
const MAX_LISTED: usize = 500;
const PROGRESS_EVERY: usize = 64;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanRequest {
    pub folder: String,
    pub min_size_bytes: u64,
    /// Folder levels below the root to read. None reads everything.
    pub max_depth: Option<usize>,
    /// Folders to leave out, as absolute paths.
    pub exclude: Vec<String>,
    /// File types to add instead of the default list.
    pub extensions: Option<Vec<String>>,
    /// What the library already knows, so unchanged files are not read again.
    pub known: Vec<KnownFile>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownFile {
    pub path: String,
    pub size: u64,
    pub modified: Option<u64>,
    pub fingerprint: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    pub filename: String,
    pub size: u64,
    pub modified: Option<u64>,
    /// None when the file cannot be read now or only exists in the cloud.
    pub fingerprint: Option<String>,
    pub nfo_modified: Option<u64>,
    pub subtitle_paths: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    TooSmall,
    Excluded,
    /// A video type that needs opting in to.
    Unsupported,
    /// A default type the folder's own list leaves out.
    FileType,
    TooDeep,
    /// A shortcut-like folder or file link, which could loop or count twice.
    Link,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub path: String,
    pub reason: SkipReason,
    pub size: Option<u64>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum IssueKind {
    AccessDenied,
    Vanished,
    Unreadable,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub path: String,
    pub kind: IssueKind,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub files: Vec<ScannedFile>,
    pub skipped: Vec<Skipped>,
    pub skipped_counts: HashMap<SkipReason, usize>,
    /// Places the scan could not read. Nothing below them may be called missing.
    pub issues: Vec<Issue>,
    pub issue_count: usize,
    pub folders_read: usize,
    pub cancelled: bool,
    /// The folder could not be opened at all, for example an unplugged drive.
    pub unavailable: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Reading,
    Fingerprinting,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub done: usize,
    /// Only known once the folder has been read.
    pub total: Option<usize>,
    pub found: usize,
}

pub(crate) fn modified_ms(meta: &Metadata) -> Option<u64> {
    let since = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(since.as_millis()).ok()
}

/// Paths compare without case or slash direction on Windows.
pub fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.replace('\\', "/").trim_end_matches('/').to_lowercase()
    } else {
        path.trim_end_matches('/').to_string()
    }
}

/// Reads one library folder. `cancelled` is asked often and `progress` gets a
/// bounded number of calls, so the caller stays responsive on large folders.
pub fn scan(
    request: &ScanRequest,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(Progress),
) -> ScanReport {
    let mut report = ScanReport::default();
    let root = PathBuf::from(&request.folder);
    if std::fs::read_dir(&root).is_err() {
        report.unavailable = true;
        return report;
    }
    let found = walk(request, &root, &mut report, cancelled, progress);
    if report.cancelled {
        return report;
    }
    describe(request, found, &mut report, cancelled, progress);
    report
}

struct Found {
    path: PathBuf,
    meta: Metadata,
}

fn walk(
    request: &ScanRequest,
    root: &Path,
    report: &mut ScanReport,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(Progress),
) -> Vec<Found> {
    let excluded: Vec<String> = request.exclude.iter().map(|path| path_key(path)).collect();
    let extensions: Option<Vec<String>> = request.extensions.as_ref().map(|list| {
        list.iter()
            .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
            .filter(|ext| !ext.is_empty())
            .collect()
    });
    let mut found = Vec::new();
    let mut seen = 0usize;
    let mut entries = WalkDir::new(root).follow_links(false).into_iter();
    while let Some(entry) = entries.next() {
        seen += 1;
        if seen.is_multiple_of(PROGRESS_EVERY) {
            if cancelled() {
                report.cancelled = true;
                return Vec::new();
            }
            progress(Progress {
                phase: Phase::Reading,
                done: report.folders_read,
                total: None,
                found: found.len(),
            });
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                let path = error.path().unwrap_or(root).to_path_buf();
                report.issue(&path, error.io_error().map(|e| e.kind()));
                continue;
            }
        };
        if entry.depth() == 0 {
            report.folders_read += 1;
            continue;
        }
        if entry.file_type().is_dir() {
            if is_system_dir(&entry) {
                entries.skip_current_dir();
                continue;
            }
            let key = path_key(&entry.path().to_string_lossy());
            let reason = if excluded.contains(&key) {
                Some(SkipReason::Excluded)
            } else if request.max_depth.is_some_and(|max| entry.depth() > max) {
                Some(SkipReason::TooDeep)
            } else {
                None
            };
            if let Some(reason) = reason {
                report.skip(entry.path(), reason, None);
                entries.skip_current_dir();
            } else {
                report.folders_read += 1;
            }
            continue;
        }
        let Some(ext) = extension(entry.path()) else {
            if entry.path_is_symlink() {
                report.skip(entry.path(), SkipReason::Link, None);
            }
            continue;
        };
        let known_video = VIDEO_EXTS.contains(&ext.as_str());
        let wanted = match &extensions {
            Some(list) => list.contains(&ext),
            None => known_video,
        };
        let video_like = wanted || known_video || UNSUPPORTED_EXTS.contains(&ext.as_str());
        if entry.path_is_symlink() {
            if video_like {
                report.skip(entry.path(), SkipReason::Link, None);
            }
            continue;
        }
        if !video_like {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(error) => {
                report.issue(entry.path(), error.io_error().map(|e| e.kind()));
                continue;
            }
        };
        if !wanted {
            let reason = if known_video {
                SkipReason::FileType
            } else {
                SkipReason::Unsupported
            };
            report.skip(entry.path(), reason, Some(meta.len()));
        } else if meta.len() < request.min_size_bytes {
            report.skip(entry.path(), SkipReason::TooSmall, Some(meta.len()));
        } else {
            found.push(Found {
                path: entry.into_path(),
                meta,
            });
        }
    }
    found
}

fn describe(
    request: &ScanRequest,
    found: Vec<Found>,
    report: &mut ScanReport,
    cancelled: &dyn Fn() -> bool,
    progress: &mut dyn FnMut(Progress),
) {
    let known: HashMap<String, &KnownFile> = request
        .known
        .iter()
        .map(|file| (path_key(&file.path), file))
        .collect();
    let total = found.len();
    let mut folder: Option<(PathBuf, Folder)> = None;
    for (done, Found { path, meta }) in found.into_iter().enumerate() {
        if cancelled() {
            report.cancelled = true;
            return;
        }
        let kept = known
            .get(&path_key(&path.to_string_lossy()))
            .filter(|file| file.size == meta.len() && file.modified == modified_ms(&meta))
            .map(|file| file.fingerprint.clone());
        let parent = path.parent().unwrap_or(Path::new("")).to_path_buf();
        if folder.as_ref().map(|(dir, _)| dir) != Some(&parent) {
            let read = Folder::read(&parent);
            folder = Some((parent, read));
        }
        if let Some((_, folder)) = &folder {
            report.files.push(scanned(&path, &meta, kept, folder));
        }
        if (done + 1).is_multiple_of(8) || done + 1 == total {
            progress(Progress {
                phase: Phase::Fingerprinting,
                done: done + 1,
                total: Some(total),
                found: total,
            });
        }
    }
}

fn scanned(path: &Path, meta: &Metadata, kept: Option<String>, folder: &Folder) -> ScannedFile {
    let size = meta.len();
    let fingerprint = match kept {
        Some(value) => Some(value),
        None if is_online_only(meta) => None,
        // A file still being copied is locked; the next scan reads it.
        None => fingerprint(path, size).ok(),
    };
    ScannedFile {
        path: path.to_string_lossy().to_string(),
        filename: path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default(),
        size,
        modified: modified_ms(meta),
        fingerprint,
        nfo_modified: nfo_modified_ms(path),
        subtitle_paths: folder.subtitles_for(path),
    }
}

/// One file as a scan would report it, for a file the user picked.
pub fn describe_file(path: &Path) -> Option<ScannedFile> {
    let meta = std::fs::metadata(path).ok().filter(Metadata::is_file)?;
    let folder = Folder::read(path.parent()?);
    Some(scanned(path, &meta, None, &folder))
}

fn is_system_dir(entry: &DirEntry) -> bool {
    entry
        .file_name()
        .to_str()
        .is_some_and(|name| SYSTEM_DIRS.contains(&name.to_ascii_lowercase().as_str()))
}

impl ScanReport {
    fn skip(&mut self, path: &Path, reason: SkipReason, size: Option<u64>) {
        *self.skipped_counts.entry(reason).or_default() += 1;
        if self.skipped.len() < MAX_LISTED {
            self.skipped.push(Skipped {
                path: path.to_string_lossy().to_string(),
                reason,
                size,
            });
        }
    }

    fn issue(&mut self, path: &Path, kind: Option<ErrorKind>) {
        self.issue_count += 1;
        // Every unreadable place matters: it decides what may be called missing.
        self.issues.push(Issue {
            path: path.to_string_lossy().to_string(),
            kind: match kind {
                Some(ErrorKind::PermissionDenied) => IssueKind::AccessDenied,
                Some(ErrorKind::NotFound) => IssueKind::Vanished,
                _ => IssueKind::Unreadable,
            },
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn library(files: &[(&str, usize)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, size) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, vec![name.len() as u8; *size]).unwrap();
        }
        dir
    }

    fn request(dir: &Path) -> ScanRequest {
        ScanRequest {
            folder: dir.to_string_lossy().to_string(),
            ..Default::default()
        }
    }

    fn run(request: &ScanRequest) -> ScanReport {
        scan(request, &|| false, &mut |_| {})
    }

    fn names(report: &ScanReport) -> Vec<String> {
        let mut out: Vec<String> = report.files.iter().map(|f| f.filename.clone()).collect();
        out.sort();
        out
    }

    #[test]
    fn every_file_left_out_has_a_reason() {
        let dir = library(&[
            ("a.mkv", 100),
            ("clip.mkv", 10),
            ("disc.iso", 100),
            ("notes.txt", 100),
            ("Private/b.mkv", 100),
            ("deep/er/c.mkv", 100),
            ("$RECYCLE.BIN/gone.mkv", 100),
        ]);
        let mut req = request(dir.path());
        req.min_size_bytes = 50;
        req.max_depth = Some(1);
        req.exclude = vec![dir.path().join("Private").to_string_lossy().to_string()];
        let report = run(&req);
        assert_eq!(names(&report), ["a.mkv"]);
        let count = |reason| report.skipped_counts.get(&reason).copied().unwrap_or(0);
        assert_eq!(count(SkipReason::TooSmall), 1);
        assert_eq!(count(SkipReason::Unsupported), 1);
        assert_eq!(count(SkipReason::Excluded), 1);
        assert_eq!(count(SkipReason::TooDeep), 1);
        assert_eq!(report.skipped.len(), 4);
    }

    #[test]
    fn depth_is_unlimited_unless_the_folder_sets_one() {
        let dir = library(&[("1/2/3/4/5/6/7/8/9/10/a.mkv", 10)]);
        assert_eq!(names(&run(&request(dir.path()))), ["a.mkv"]);
    }

    #[test]
    fn a_folder_can_choose_its_file_types() {
        let dir = library(&[("a.mkv", 10), ("b.VOB", 10)]);
        let mut req = request(dir.path());
        req.extensions = Some(vec![".vob".into()]);
        let report = run(&req);
        assert_eq!(names(&report), ["b.VOB"]);
        assert_eq!(report.skipped[0].reason, SkipReason::FileType);
    }

    #[test]
    fn unchanged_files_keep_their_fingerprint_without_being_read() {
        let dir = library(&[("a.mkv", 10)]);
        let first = run(&request(dir.path()));
        let file = &first.files[0];
        let mut req = request(dir.path());
        req.known = vec![KnownFile {
            path: file.path.clone(),
            size: file.size,
            modified: file.modified,
            fingerprint: "kept".into(),
        }];
        assert_eq!(run(&req).files[0].fingerprint.as_deref(), Some("kept"));
        req.known[0].size += 1;
        assert_eq!(run(&req).files[0].fingerprint, file.fingerprint);
    }

    #[test]
    fn a_picked_file_is_described_as_a_scan_would() {
        let dir = library(&[("a.mkv", 10), ("a.srt", 1)]);
        let scanned = run(&request(dir.path())).files.remove(0);
        assert_eq!(describe_file(&dir.path().join("a.mkv")), Some(scanned));
        assert_eq!(describe_file(dir.path()), None);
    }

    #[test]
    fn a_folder_that_cannot_be_opened_is_unavailable_not_empty() {
        let dir = tempfile::tempdir().unwrap();
        let report = run(&request(&dir.path().join("unplugged")));
        assert!(report.unavailable);
        assert!(report.files.is_empty());
    }

    #[test]
    fn cancelling_stops_and_says_so() {
        let dir = library(&[("a.mkv", 10), ("b.mkv", 10), ("c.mkv", 10)]);
        let asked = Cell::new(0);
        let report = scan(
            &request(dir.path()),
            &|| {
                asked.set(asked.get() + 1);
                asked.get() > 1
            },
            &mut |_| {},
        );
        assert!(report.cancelled);
        assert_eq!(report.files.len(), 1);
    }

    #[test]
    fn progress_ends_at_the_total() {
        let dir = library(&[("a.mkv", 10), ("b.mkv", 10)]);
        let mut last = None;
        scan(&request(dir.path()), &|| false, &mut |p| last = Some(p));
        let last = last.unwrap();
        assert_eq!((last.done, last.total), (2, Some(2)));
    }

    #[test]
    fn sidecars_are_reported_with_their_video() {
        let dir = library(&[("a.mkv", 10), ("a.ar.srt", 1), ("a.nfo", 1), ("b.mkv", 10)]);
        let report = run(&request(dir.path()));
        let a = report.files.iter().find(|f| f.filename == "a.mkv").unwrap();
        let b = report.files.iter().find(|f| f.filename == "b.mkv").unwrap();
        assert_eq!(a.subtitle_paths.len(), 1);
        assert!(a.nfo_modified.is_some());
        assert!(b.subtitle_paths.is_empty() && b.nfo_modified.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_folders_are_reported() {
        use std::os::unix::fs::PermissionsExt;
        let dir = library(&[("a.mkv", 10), ("locked/b.mkv", 10)]);
        let locked = dir.path().join("locked");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let readable_anyway = std::fs::read_dir(&locked).is_ok();
        let report = run(&request(dir.path()));
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        if readable_anyway {
            return; // running as root
        }
        assert_eq!(names(&report), ["a.mkv"]);
        assert_eq!(report.issues[0].kind, IssueKind::AccessDenied);
        assert_eq!(report.issues[0].path, locked.to_string_lossy());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed_and_are_reported() {
        let dir = library(&[("real/a.mkv", 10)]);
        std::os::unix::fs::symlink(dir.path(), dir.path().join("loop")).unwrap();
        let report = run(&request(dir.path()));
        assert_eq!(names(&report), ["a.mkv"]);
        assert_eq!(report.skipped[0].reason, SkipReason::Link);
    }
}
