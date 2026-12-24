use crate::media::{extension, SUBTITLE_EXTS, UNSUPPORTED_EXTS, VIDEO_EXTS};
use crate::probe::is_removable;
use notify::event::{EventKind, ModifyKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

/// Quiet time after the last change before a folder counts as settled.
const QUIET: Duration = Duration::from_secs(5);
/// A copy that never pauses still gets a scan this often.
const MAX_WAIT: Duration = Duration::from_secs(90);
/// How often drives and shares are checked for having come or gone.
const AVAILABILITY: Duration = Duration::from_secs(20);
const TICK: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Files changed.
    Changed,
    /// Events may have been lost, so the whole folder needs reading again.
    Lost,
    /// A drive or share is back.
    Returned,
    /// A drive or share went away.
    Unavailable,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub folder: String,
    pub reason: Reason,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderState {
    pub folder: String,
    pub available: bool,
    /// False for removable drives and file systems that cannot report changes;
    /// only scans see those.
    pub watching: bool,
}

/// Collects bursts of events into one change per folder.
#[derive(Default)]
pub struct Debouncer {
    pending: HashMap<PathBuf, Pending>,
}

struct Pending {
    first: Instant,
    last: Instant,
    lost: bool,
}

impl Debouncer {
    pub fn note(&mut self, folder: &Path, lost: bool, now: Instant) {
        let entry = self.pending.entry(folder.to_path_buf()).or_insert(Pending {
            first: now,
            last: now,
            lost,
        });
        entry.last = now;
        entry.lost |= lost;
    }

    pub fn forget(&mut self, folder: &Path) {
        self.pending.remove(folder);
    }

    pub fn take_due(&mut self, now: Instant) -> Vec<(PathBuf, Reason)> {
        let due: Vec<PathBuf> = self
            .pending
            .iter()
            .filter(|(_, p)| now - p.last >= QUIET || now - p.first >= MAX_WAIT)
            .map(|(folder, _)| folder.clone())
            .collect();
        due.into_iter()
            .filter_map(|folder| {
                let pending = self.pending.remove(&folder)?;
                let reason = if pending.lost {
                    Reason::Lost
                } else {
                    Reason::Changed
                };
                Some((folder, reason))
            })
            .collect()
    }
}

/// Reading or fingerprinting a file must not start another scan, and most
/// files beside a video say nothing about the library.
fn is_relevant(event: &Event, path: &Path) -> bool {
    match event.kind {
        EventKind::Access(_) => return false,
        EventKind::Modify(ModifyKind::Metadata(_)) => return false,
        _ => {}
    }
    match extension(path) {
        // Folders, and deleted paths nothing more is known about.
        None => true,
        Some(ext) => {
            let ext = ext.as_str();
            VIDEO_EXTS.contains(&ext)
                || UNSUPPORTED_EXTS.contains(&ext)
                || SUBTITLE_EXTS.contains(&ext)
                || ext == "nfo"
                || !is_plain_file_change(&event.kind)
        }
    }
}

/// Creating, removing or renaming "Movie.Name.2020" may concern a folder with a
/// dot in its name; writing to it can only concern a file.
fn is_plain_file_change(kind: &EventKind) -> bool {
    matches!(kind, EventKind::Modify(ModifyKind::Data(_)))
}

enum Command {
    Folders(Vec<PathBuf>, Sender<Vec<FolderState>>),
    Event(notify::Result<Event>),
    Stop,
}

/// Watches library folders on its own thread. Dropping it stops the thread.
pub struct FolderWatcher {
    commands: Sender<Command>,
}

impl FolderWatcher {
    pub fn new(on_change: impl Fn(Change) + Send + 'static) -> Self {
        let (commands, inbox) = channel();
        let events = commands.clone();
        std::thread::Builder::new()
            .name("library-watch".into())
            .spawn(move || Worker::new(events, Box::new(on_change)).run(inbox))
            .ok();
        Self { commands }
    }

    /// Replaces the watched folders and says which ones could be watched.
    pub fn set_folders(&self, folders: Vec<PathBuf>) -> Vec<FolderState> {
        let (reply, answer) = channel();
        if self
            .commands
            .send(Command::Folders(folders, reply))
            .is_err()
        {
            return Vec::new();
        }
        answer
            .recv_timeout(Duration::from_secs(30))
            .unwrap_or_default()
    }
}

impl Drop for FolderWatcher {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Stop);
    }
}

struct Watched {
    path: PathBuf,
    available: bool,
    watching: bool,
}

struct Worker {
    events: Sender<Command>,
    on_change: Box<dyn Fn(Change) + Send>,
    watcher: Option<RecommendedWatcher>,
    folders: Vec<Watched>,
    debouncer: Debouncer,
    checked: Instant,
}

impl Worker {
    fn new(events: Sender<Command>, on_change: Box<dyn Fn(Change) + Send>) -> Self {
        Self {
            events,
            on_change,
            watcher: None,
            folders: Vec::new(),
            debouncer: Debouncer::default(),
            checked: Instant::now(),
        }
    }

    fn run(mut self, inbox: Receiver<Command>) {
        loop {
            match inbox.recv_timeout(TICK) {
                Ok(Command::Folders(folders, reply)) => {
                    let _ = reply.send(self.set_folders(folders));
                }
                Ok(Command::Event(event)) => self.handle(event),
                Ok(Command::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => {}
            }
            let now = Instant::now();
            for (folder, reason) in self.debouncer.take_due(now) {
                self.report(&folder, reason);
            }
            if now - self.checked >= AVAILABILITY {
                self.checked = now;
                self.check_availability();
            }
        }
    }

    fn report(&self, folder: &Path, reason: Reason) {
        (self.on_change)(Change {
            folder: folder.to_string_lossy().to_string(),
            reason,
        });
    }

    fn set_folders(&mut self, folders: Vec<PathBuf>) -> Vec<FolderState> {
        let gone: Vec<PathBuf> = self
            .folders
            .iter()
            .filter(|old| !folders.contains(&old.path))
            .map(|old| old.path.clone())
            .collect();
        for path in gone {
            self.unwatch(&path);
            self.debouncer.forget(&path);
            self.folders.retain(|old| old.path != path);
        }
        for path in folders {
            if self.folders.iter().any(|old| old.path == path) {
                continue;
            }
            let available = path.is_dir();
            let watching = available && self.watch(&path);
            self.folders.push(Watched {
                path,
                available,
                watching,
            });
        }
        self.folders
            .iter()
            .map(|folder| FolderState {
                folder: folder.path.to_string_lossy().to_string(),
                available: folder.available,
                watching: folder.watching,
            })
            .collect()
    }

    fn watch(&mut self, path: &Path) -> bool {
        if is_removable(path) {
            return false;
        }
        if self.watcher.is_none() {
            let events = self.events.clone();
            self.watcher = notify::recommended_watcher(move |event| {
                let _ = events.send(Command::Event(event));
            })
            .ok();
        }
        self.watcher
            .as_mut()
            .is_some_and(|watcher| watcher.watch(path, RecursiveMode::Recursive).is_ok())
    }

    fn unwatch(&mut self, path: &Path) {
        if let Some(watcher) = self.watcher.as_mut() {
            let _ = watcher.unwatch(path);
        }
    }

    fn handle(&mut self, event: notify::Result<Event>) {
        let now = Instant::now();
        let event = match event {
            Ok(event) if !event.need_rescan() => event,
            // The event queue overflowed or the watch broke. What was lost is
            // unknown, so every folder it could concern is read again.
            other => {
                let paths = match other {
                    Ok(event) => event.paths,
                    Err(error) => error.paths,
                };
                for folder in &self.folders {
                    if paths.is_empty() || paths.iter().any(|p| related(p, &folder.path)) {
                        self.debouncer.note(&folder.path, true, now);
                    }
                }
                return;
            }
        };
        for path in &event.paths {
            if !is_relevant(&event, path) {
                continue;
            }
            let owner = self
                .folders
                .iter()
                .filter(|folder| path.starts_with(&folder.path))
                .max_by_key(|folder| folder.path.components().count());
            if let Some(folder) = owner {
                self.debouncer.note(&folder.path.clone(), false, now);
            }
        }
    }

    fn check_availability(&mut self) {
        for index in 0..self.folders.len() {
            let path = self.folders[index].path.clone();
            let available = path.is_dir();
            let was = self.folders[index].available;
            if available && !self.folders[index].watching {
                self.folders[index].watching = self.watch(&path);
            }
            if available == was {
                continue;
            }
            self.folders[index].available = available;
            if available {
                // The old watch died with the drive.
                self.unwatch(&path);
                self.folders[index].watching = self.watch(&path);
                self.report(&path, Reason::Returned);
            } else {
                self.debouncer.forget(&path);
                self.report(&path, Reason::Unavailable);
            }
        }
    }
}

fn related(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, DataChange, MetadataKind};

    fn event(kind: EventKind) -> Event {
        Event::new(kind)
    }

    #[test]
    fn a_burst_becomes_one_change_after_it_settles() {
        let mut debouncer = Debouncer::default();
        let folder = Path::new("Movies");
        let start = Instant::now();
        for second in 0..4 {
            debouncer.note(folder, false, start + Duration::from_secs(second));
        }
        assert!(debouncer
            .take_due(start + Duration::from_secs(5))
            .is_empty());
        assert_eq!(
            debouncer.take_due(start + Duration::from_secs(9)),
            [(folder.to_path_buf(), Reason::Changed)]
        );
        assert!(debouncer
            .take_due(start + Duration::from_secs(99))
            .is_empty());
    }

    #[test]
    fn a_copy_that_never_pauses_still_gets_scanned() {
        let mut debouncer = Debouncer::default();
        let folder = Path::new("Movies");
        let start = Instant::now();
        for second in 0..=90 {
            debouncer.note(folder, false, start + Duration::from_secs(second));
        }
        assert_eq!(debouncer.take_due(start + MAX_WAIT).len(), 1);
    }

    #[test]
    fn one_lost_event_marks_the_whole_burst() {
        let mut debouncer = Debouncer::default();
        let folder = Path::new("Movies");
        let start = Instant::now();
        debouncer.note(folder, true, start);
        debouncer.note(folder, false, start);
        assert_eq!(debouncer.take_due(start + QUIET)[0].1, Reason::Lost);
    }

    #[test]
    fn reading_a_file_or_writing_artwork_starts_nothing() {
        let data = EventKind::Modify(ModifyKind::Data(DataChange::Any));
        let video = Path::new("a.mkv");
        assert!(!is_relevant(
            &event(EventKind::Access(AccessKind::Any)),
            video
        ));
        assert!(!is_relevant(
            &event(EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any))),
            video
        ));
        assert!(!is_relevant(&event(data), Path::new("poster.jpg")));
        assert!(is_relevant(&event(data), video));
        assert!(is_relevant(&event(data), Path::new("a.nfo")));
        assert!(is_relevant(
            &event(EventKind::Create(CreateKind::Any)),
            Path::new("Movie.Name.2020")
        ));
    }

    #[test]
    fn new_files_and_missing_folders_are_noticed() {
        let dir = tempfile::tempdir().unwrap();
        let (sender, changes) = channel();
        let watcher = FolderWatcher::new(move |change| {
            let _ = sender.send(change);
        });
        let states =
            watcher.set_folders(vec![dir.path().to_path_buf(), dir.path().join("not-there")]);
        assert_eq!(states.len(), 2);
        assert!(states[0].available && states[0].watching);
        assert!(!states[1].available && !states[1].watching);

        std::fs::write(dir.path().join("a.mkv"), b"x").unwrap();
        let change = changes.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(change.reason, Reason::Changed);
        assert_eq!(change.folder, dir.path().to_string_lossy());
    }
}
