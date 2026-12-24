use sha2::{Digest, Sha256};
use std::fs::{File, Metadata};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

const SAMPLE: u64 = 64 * 1024;

/// Identifies a file by its size and three 64 KB samples. Reading a whole
/// library would take hours on a slow disk; the start, middle and end of a
/// video already differ between encodes, and the size is part of the hash.
pub fn fingerprint(path: &Path, size: u64) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    hash.update(size.to_le_bytes());
    let mut buffer = vec![0u8; SAMPLE as usize];
    for offset in sample_offsets(size) {
        file.seek(SeekFrom::Start(offset))?;
        let mut filled = 0;
        while filled < buffer.len() {
            match file.read(&mut buffer[filled..])? {
                0 => break,
                read => filled += read,
            }
        }
        hash.update(&buffer[..filled]);
    }
    let digest = hash.finalize();
    Ok(digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn sample_offsets(size: u64) -> Vec<u64> {
    if size <= SAMPLE * 3 {
        return (0..size.div_ceil(SAMPLE)).map(|n| n * SAMPLE).collect();
    }
    vec![0, (size - SAMPLE) / 2, size - SAMPLE]
}

/// True for cloud placeholders. Reading one would download the whole video.
#[cfg(windows)]
pub fn is_online_only(meta: &Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const OFFLINE: u32 = 0x1000;
    const RECALL_ON_OPEN: u32 = 0x4_0000;
    const RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
    meta.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0
}

#[cfg(not(windows))]
pub fn is_online_only(_meta: &Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn copies_match_and_different_content_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let mut bytes = vec![7u8; 1_000_000];
        let a = write(dir.path(), "a.mkv", &bytes);
        let b = write(dir.path(), "b.mkv", &bytes);
        let same = fingerprint(&a, 1_000_000).unwrap();
        assert_eq!(same, fingerprint(&b, 1_000_000).unwrap());
        assert_eq!(same.len(), 32);
        bytes[500_000] = 8;
        let c = write(dir.path(), "c.mkv", &bytes);
        assert_ne!(same, fingerprint(&c, 1_000_000).unwrap());
    }

    #[test]
    fn small_and_empty_files_are_hashed_whole() {
        let dir = tempfile::tempdir().unwrap();
        let empty = write(dir.path(), "empty.mkv", b"");
        let small = write(dir.path(), "small.mkv", b"abc");
        assert_ne!(
            fingerprint(&empty, 0).unwrap(),
            fingerprint(&small, 3).unwrap()
        );
        assert_eq!(sample_offsets(0), Vec::<u64>::new());
        assert_eq!(sample_offsets(SAMPLE + 1), vec![0, SAMPLE]);
    }
}
