use serde::Serialize;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PathStatus {
    Exists,
    /// The drive answers and the path is not there.
    Missing,
    /// The drive, network share or parent cannot be reached, so nothing is
    /// known about the path. It must never be treated as deleted.
    Unavailable,
}

/// The drive or network share a path lives on.
pub fn volume_root(path: &Path) -> Option<PathBuf> {
    let mut parts = path.components();
    match parts.next()? {
        prefix @ Component::Prefix(_) => {
            let mut root = PathBuf::from(prefix.as_os_str());
            root.push(std::path::MAIN_SEPARATOR_STR);
            Some(root)
        }
        Component::RootDir => Some(PathBuf::from(std::path::MAIN_SEPARATOR_STR)),
        _ => None,
    }
}

pub fn status(path: &Path) -> PathStatus {
    match std::fs::metadata(path) {
        Ok(_) => PathStatus::Exists,
        Err(error) if error.kind() == ErrorKind::NotFound => match volume_root(path) {
            Some(root) if std::fs::metadata(&root).is_err() => PathStatus::Unavailable,
            _ => PathStatus::Missing,
        },
        // Access denied, a dropped share or a sleeping disk says nothing about deletion.
        Err(_) => PathStatus::Unavailable,
    }
}

/// A native watch keeps the drive open, and Windows then refuses to eject it.
#[cfg(windows)]
pub fn is_removable(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    const DRIVE_REMOVABLE: u32 = 2;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    volume_root(path).is_some_and(|root| {
        let wide: Vec<u16> = root.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: `wide` is a NUL-terminated string that outlives the call.
        unsafe { GetDriveTypeW(wide.as_ptr()) == DRIVE_REMOVABLE }
    })
}

#[cfg(not(windows))]
pub fn is_removable(_path: &Path) -> bool {
    false
}

/// A library folder that vanished is usually an unplugged disk mounted in
/// place, so only a file below a folder that still answers can be missing.
pub fn status_in_folder(path: &Path, folder: Option<&Path>) -> PathStatus {
    let found = status(path);
    if found == PathStatus::Missing && folder.is_some_and(|dir| !dir.is_dir()) {
        return PathStatus::Unavailable;
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deleted_file_is_missing_but_a_lost_folder_is_unavailable() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("Movies");
        std::fs::create_dir(&folder).unwrap();
        let file = folder.join("a.mkv");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(status_in_folder(&file, Some(&folder)), PathStatus::Exists);
        std::fs::remove_file(&file).unwrap();
        assert_eq!(status_in_folder(&file, Some(&folder)), PathStatus::Missing);
        std::fs::remove_dir(&folder).unwrap();
        assert_eq!(
            status_in_folder(&file, Some(&folder)),
            PathStatus::Unavailable
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_drive_that_is_not_there_is_unavailable() {
        let free = ('D'..='Z')
            .rev()
            .map(|letter| PathBuf::from(format!("{letter}:\\")))
            .find(|root| !root.exists())
            .expect("a free drive letter");
        assert_eq!(
            status(&free.join("Movies").join("a.mkv")),
            PathStatus::Unavailable
        );
        assert_eq!(
            volume_root(Path::new(r"C:\a\b")),
            Some(PathBuf::from(r"C:\"))
        );
    }
}
