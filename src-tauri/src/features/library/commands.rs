use frame_library::probe::{self, PathStatus};
use frame_library::scan::{self, Progress, ScanReport, ScanRequest, ScannedFile};
use frame_library::watch::{FolderState, FolderWatcher};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

#[derive(Default)]
pub struct LibraryState {
    scans: Mutex<HashMap<String, Arc<AtomicBool>>>,
    watcher: Mutex<Option<Arc<FolderWatcher>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanProgress {
    scan_id: String,
    #[serde(flatten)]
    progress: Progress,
}

/// Reads one library folder off the main thread. `scan_id` names it in
/// `harbor://library-scan` events and in `library_cancel_scan`.
#[tauri::command]
pub async fn library_scan_folder(
    app: AppHandle,
    state: State<'_, LibraryState>,
    scan_id: String,
    request: ScanRequest,
) -> Result<ScanReport, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    lock(&state.scans).insert(scan_id.clone(), cancel.clone());
    let id = scan_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut last = Instant::now();
        scan::scan(
            &request,
            &|| cancel.load(Ordering::Relaxed),
            &mut |progress| {
                let finished = progress.total == Some(progress.done);
                if !finished && last.elapsed() < PROGRESS_INTERVAL {
                    return;
                }
                last = Instant::now();
                let _ = app.emit(
                    "harbor://library-scan",
                    ScanProgress {
                        scan_id: id.clone(),
                        progress,
                    },
                );
            },
        )
    })
    .await
    .map_err(|error| error.to_string());
    lock(&state.scans).remove(&scan_id);
    result
}

#[tauri::command]
pub fn library_cancel_scan(state: State<'_, LibraryState>, scan_id: String) {
    if let Some(cancel) = lock(&state.scans).get(&scan_id) {
        cancel.store(true, Ordering::Relaxed);
    }
}

#[derive(Deserialize)]
pub struct ProbeRequest {
    path: String,
    /// The library folder the path belongs to, when it has one.
    folder: Option<String>,
}

/// Tells existing files from deleted ones and from drives that are not there.
#[tauri::command]
pub async fn library_probe_paths(paths: Vec<ProbeRequest>) -> Result<Vec<PathStatus>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|item| {
                probe::status_in_folder(
                    Path::new(&item.path),
                    item.folder.as_deref().map(Path::new),
                )
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

/// Reads one file the user picked to stand in for a missing one.
#[tauri::command]
pub async fn library_describe_file(path: String) -> Result<Option<ScannedFile>, String> {
    tauri::async_runtime::spawn_blocking(move || scan::describe_file(Path::new(&path)))
        .await
        .map_err(|error| error.to_string())
}

/// Replaces the set of watched folders. Changes arrive as
/// `harbor://library-changed` events and only ever ask for a normal scan.
#[tauri::command]
pub async fn library_watch_folders(
    app: AppHandle,
    state: State<'_, LibraryState>,
    folders: Vec<String>,
) -> Result<Vec<FolderState>, String> {
    let watcher = lock(&state.watcher)
        .get_or_insert_with(|| {
            Arc::new(FolderWatcher::new(move |change| {
                let _ = app.emit("harbor://library-changed", change);
            }))
        })
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        watcher.set_folders(folders.into_iter().map(PathBuf::from).collect())
    })
    .await
    .map_err(|error| error.to_string())
}
