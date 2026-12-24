# Frame architecture

Frame runs on Windows 10/11 x64. The WebView2 interface renders the library and controls. Rust handles filesystem access, native windows and libmpv. A browser preview is available for interface development. It cannot verify native playback, Windows message handling or the installer.

## From folder to screen

1. A folder enters through the Local tab, a drop on the window or a change on disk. `src/features/library/local-library/scan-service.ts` runs one scan at a time and calls the Rust command `library_scan_folder`, a thin wrapper around `crates/frame-library/`.
2. The crate returns the video files it found, what it skipped and why, and places it could not read. `scan-plan.ts` compares that with the saved library and decides what is new, changed, moved, back or missing. Only new and changed files are looked up again. A missing network service must leave a local file playable.
3. Navigation pushes a detail or player frame. The player chooses the local file or a video source and invokes the native playback bridge. React listens for playback and track events so the controls reflect what mpv actually did.
4. Progress and history are associated with the current profile. Changing directories in the source tree does not change the names of saved keys, files or IPC commands.

## Local library rules

- A file counts as missing only when a complete scan of a connected folder did not find it. Folders that are disconnected, or places that could not be read, never mark anything as missing. Missing entries keep their history and corrections until the user removes them.
- A moved or renamed file is recognized by its fingerprint: its size and samples of its content (`fingerprint.rs`). The entry keeps its id and everything saved with it.
- Title information is taken in this order: the user's correction, a `.nfo` file, what is already saved, then TMDB. Corrections set `matchLocked` or `episodeLocked`, and scans leave those fields alone.
- `watch.rs` waits until a folder has been quiet before reporting a change, so a copy in progress is read once. Removable drives are not held open; they are checked for presence instead, so Windows can still eject them. Monitoring pauses during playback.
- Frame never deletes or moves video files. Duplicate copies are only listed.
- Folder settings live in `harbor.library.folders.v1`. TMDB answers for offline use live in the `frame-tmdb-offline` IndexedDB database, without the API key, and can be cleared in Settings.

## Frontend ownership

| Area                                                    | Where to start                                                                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup and global providers                            | `src/main.tsx`, `src/App.tsx` and `src/app/providers/`                                                                                                                                               |
| Navigation stack, view registry and retained layers     | `src/app/navigation/view.tsx`, `src/app/views.tsx` and `src/app/layer-lifecycle.ts`                                                                                                                  |
| Library, watchlist, collections, profiles and discovery | Corresponding directories under `src/features/`. The Local tab owns scan presentation and progress.                                                                                                  |
| Player and subtitles                                    | `src/views/player.tsx` composes the interface. `src/features/player/engine/` owns playback coordination. `src/features/subtitles/` owns subtitle preparation, selection support and synchronization. |
| Providers and add-ons                                   | `src/features/metadata/`, `src/features/addons/` and service clients under `src/lib/providers/`. The add-on runtime owns its worker and provider compatibility code.                                 |
| Settings and themes                                     | `src/views/settings/` renders panels. Searchable options live in `src/features/settings/search/`. Theme code is under `src/features/themes/` and the existing theme modules in `src/lib/`.           |
| Network and persistence                                 | `src/infrastructure/networking/safe-fetch.ts` selects the HTTP transport. `src/infrastructure/persistence/file-store.ts` connects settings to native file persistence.                               |
| Shared interface                                        | `src/components/`, `src/hooks/` and `src/chrome/` contain shared controls, behavior and window chrome. `src/index.css` includes the selectors custom themes depend on.                               |

Navigation uses Frame’s own stack. Focus, activation and history restoration have distinct behavior. Keep those semantics when opening pages from keyboard, gamepad, file associations or a deep link.

## Native ownership

| Area                 | Implementation                                                                                                                                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tauri lifecycle      | `src-tauri/src/lib.rs` assembles plugins, registers commands and manages process-wide state and shutdown.                                                                                                                                                                         |
| Video engine         | `src-tauri/src/features/playback/mpv.rs` owns the native session and its event handling. Disk cache policy is in `features/playback/cache.rs`.                                                                                                                                    |
| Subtitles            | `features/subtitles/` handles credential lookup, downloading, unpacking and extracting subtitle tracks.                                                                                                                                                                           |
| Library and profiles | `crates/frame-library/` scans, fingerprints and watches local media and matches subtitle files. `features/library/commands.rs` exposes it to the interface. `features/profiles/` owns settings storage and staged migration from the previous application identifier.             |
| Windows integration  | `platform/windows/webview.rs` provides WebView2-specific commands. `main_window.rs` owns startup, focus and maximize handling. `video_viewport.rs` positions the native child window and restores its geometry. Taskbar, deep links and media controls share this Windows module. |
| Updates              | `features/installer/handoff.rs` and `crates/frame-install-recovery/` coordinate installer handoff and rollback. The NSIS hooks and Tauri configuration define the installer contract.                                                                                             |

Paths beginning with `features/` or `platform/` in this table are relative to `src-tauri/src/`. Tauri command names cross a process boundary. Moving the Rust function must preserve its registered name and argument shape.

## Runtime dependencies

The Windows bundle includes libmpv, mpv, FFmpeg, ffprobe, yt-dlp, fonts and VC runtime files. Setup scripts stage these inputs before packaging. Desktop extension support uses the JVM bridge in `android-extension-compat/` and Capstan. `crates/frame-library/` has no Tauri dependency, so its tests run on any platform. `crates/frame-core/` provides native stream parsing and ranking. The TypeScript pipeline also supports browser-side fallback.

## Validation

Use `pnpm run typecheck` and `pnpm test` for the interface. The Node test loader resolves application aliases and browser imports. Use `cargo check --locked --manifest-path src-tauri/Cargo.toml` and the Cargo test suites for Rust. Put the fetched libmpv DLL on PATH when running the native test executable.

Build the x64 NSIS package and run its bundle verifier before testing installation. Use an isolated Windows account for playback, scanner, persistence and upgrade tests. Check a real audio/video file, alternate tracks, seeking, subtitles and resume after restarting the application. A frontend build alone exercises none of those native paths.

[Windows setup and installer commands](../README.md#development) · [Compatibility contracts](LEGACY-COMPATIBILITY.md) · [Release process](RELEASING.md)
