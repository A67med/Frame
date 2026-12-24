//! The file-system half of Frame's local library: walking folders, matching
//! sidecar files, telling a deleted file from an unplugged drive, and watching
//! folders for changes. It knows nothing about metadata, storage or the UI.

pub mod fingerprint;
pub mod media;
pub mod probe;
pub mod scan;
pub mod sidecar;
pub mod watch;
