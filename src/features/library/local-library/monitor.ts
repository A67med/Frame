import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  prepareFolders,
  retryPendingMatches,
  scanFolders,
  setFolderAvailable,
} from "@/features/library/local-library/scan-service";
import { readFolders, subscribeFolders } from "@/features/library/local-library/folders";

/** Lets the app finish starting before the drives are read. */
const START_DELAY_MS = 8000;
const FLUSH_DELAY_MS = 1000;
/** Catches what a folder watch cannot see, such as changes made by another PC on a share. */
const FULL_CHECK_MS = 6 * 60 * 60 * 1000;

type Change = { folder: string; reason: "changed" | "lost" | "returned" | "unavailable" };

const dirty = new Set<string>();
let enabled = false;
let playing = false;
let started = false;
let watched = "";
let flushTimer: number | undefined;

/** Scans wait while a video plays, so they never compete with it for the disk. */
function flushSoon(): void {
  if (flushTimer != null || playing || !enabled || dirty.size === 0) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = undefined;
    if (playing || !enabled) return;
    const known = new Set(readFolders().map((folder) => folder.path));
    const paths = [...dirty].filter((path) => known.has(path));
    dirty.clear();
    void scanFolders(paths, { automatic: true });
  }, FLUSH_DELAY_MS);
}

function markWatchedFolders(): void {
  for (const folder of readFolders()) if (folder.watch) dirty.add(folder.path);
  flushSoon();
}

async function syncWatchers(): Promise<void> {
  const paths = enabled
    ? readFolders()
        .filter((folder) => folder.watch)
        .map((folder) => folder.path)
    : [];
  const key = paths.join("\n");
  if (key === watched) return;
  watched = key;
  const states = await invoke<{ folder: string; available: boolean }[]>("library_watch_folders", {
    folders: paths,
  });
  for (const { folder, available } of states) setFolderAvailable(folder, available);
}

function onChange({ folder, reason }: Change): void {
  if (reason === "unavailable") {
    setFolderAvailable(folder, false);
    return;
  }
  if (reason === "returned") setFolderAvailable(folder, true);
  dirty.add(folder);
  flushSoon();
}

function report(error: unknown): void {
  console.warn("[local-library] folder monitoring", error);
}

async function start(): Promise<void> {
  await prepareFolders();
  await listen<Change>("harbor://library-changed", ({ payload }) => onChange(payload));
  subscribeFolders(() => void syncWatchers().catch(report));
  window.setInterval(markWatchedFolders, FULL_CHECK_MS);
  window.addEventListener("online", () => void retryPendingMatches().catch(report));
  await syncWatchers();
  markWatchedFolders();
}

/** Turns following the disk on or off, and holds scans back during playback. */
export function setLibraryMonitoring(next: { enabled: boolean; playing: boolean }): void {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const turnedOn = next.enabled && !enabled;
  const toggled = next.enabled !== enabled;
  ({ enabled, playing } = next);
  if (!started) {
    started = true;
    window.setTimeout(() => void start().catch(report), START_DELAY_MS);
    return;
  }
  if (toggled) void syncWatchers().catch(report);
  if (turnedOn) markWatchedFolders();
  else flushSoon();
}
