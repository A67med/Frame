import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  addLocalEntries,
  localLibraryReady,
  parseFilename,
  patchLocalEntries,
  readLocalLibrary,
  setUnavailableLibraryFolders,
  type LocalEntry,
} from "@/features/library/local-library";
import { buildEntry } from "@/features/library/local-library/build-entry";
import {
  adoptFolders,
  folderFor,
  isInside,
  readFolders,
  updateFolder,
  type LibraryFolder,
} from "@/features/library/local-library/folders";
import { localPathKey, removedLocalPaths } from "@/features/library/local-library/removals";
import { planScan, type Pair, type ScanPlan } from "@/features/library/local-library/scan-plan";
import { clearSidecarCache } from "@/features/library/local-library/sidecars";
import type {
  FolderScanResult,
  FolderScanStatus,
  FolderScanSummary,
  ScannedFile,
  ScanReport,
} from "@/features/library/local-library/scan-types";
import { loadStoredSettings } from "@/lib/settings/load";

const BYTES_PER_MB = 1_000_000;
/** Lookups at once; more only runs into TMDB's rate limit. */
const LOOKUPS = 4;
/** Finished files are saved this often, so stopping keeps them. */
const COMMIT_MS = 2000;
/** Lookups that may fail in a row before the rest of a scan stops asking. */
const MAX_FAILED_LOOKUPS = 3;

export type ScanPhase = "reading" | "fingerprinting" | "matching";

export type ActiveScan = {
  folder: string;
  phase: ScanPhase;
  done: number;
  total: number | null;
  found: number;
};

export type ScanState = {
  active: ActiveScan | null;
  queue: readonly string[];
  /** Latest result per folder path. */
  results: Readonly<Record<string, FolderScanResult>>;
  unavailable: readonly string[];
  /** The scan that finished last, for messages. */
  last: { result: FolderScanResult; automatic: boolean } | null;
};

export type ScanOptions = {
  /** Started by Frame rather than by the user. */
  automatic?: boolean;
};

let state: ScanState = { active: null, queue: [], results: {}, unavailable: [], last: null };
const subscribers = new Set<() => void>();
let queued: { path: string; options: ScanOptions; done: () => void }[] = [];
let running = false;
let cancelRequested = false;
let scanCounter = 0;

function set(patch: Partial<ScanState>): void {
  state = { ...state, ...patch };
  for (const notify of subscribers) notify();
}

export function readScanState(): ScanState {
  return state;
}

export function subscribeScan(notify: () => void): () => void {
  subscribers.add(notify);
  return () => void subscribers.delete(notify);
}

export function useScanState(): ScanState {
  return useSyncExternalStore(subscribeScan, readScanState);
}

export function setFolderAvailable(path: string, available: boolean): void {
  const known = state.unavailable.includes(path);
  if (known === !available) return;
  const unavailable = available
    ? state.unavailable.filter((folder) => folder !== path)
    : [...state.unavailable, path];
  set({ unavailable });
  setUnavailableLibraryFolders(unavailable);
}

export type PathStatus = "exists" | "missing" | "unavailable";

export function probePaths(
  paths: { path: string; folder?: string | null }[],
): Promise<PathStatus[]> {
  return paths.length === 0
    ? Promise.resolve([])
    : invoke<PathStatus[]>("library_probe_paths", { paths });
}

/** Folder records for libraries that predate them, then which drives are connected. */
export async function prepareFolders(): Promise<LibraryFolder[]> {
  await localLibraryReady();
  adoptFolders(readLocalLibrary(), loadStoredSettings().localScanMode);
  const folders = readFolders();
  const status = await probePaths(folders.map(({ path }) => ({ path })));
  folders.forEach((folder, i) => setFolderAvailable(folder.path, status[i] === "exists"));
  return folders;
}

/** Queues folders and resolves once all of them were scanned or cancelled. */
export function scanFolders(paths: readonly string[], options: ScanOptions = {}): Promise<void> {
  const waits = paths.map(
    (path) =>
      new Promise<void>((done) => {
        const waiting = queued.find((item) => item.path === path);
        if (waiting) {
          // A request by the user outranks an automatic one for the same folder.
          waiting.options = {
            automatic: waiting.options.automatic && options.automatic,
          };
          const previous = waiting.done;
          waiting.done = () => {
            previous();
            done();
          };
        } else queued.push({ path, options, done });
      }),
  );
  set({ queue: queued.map((item) => item.path) });
  void run();
  return Promise.all(waits).then(() => undefined);
}

export function cancelScan(): void {
  const waiting = queued;
  queued = [];
  for (const item of waiting) item.done();
  if (state.active) {
    cancelRequested = true;
    void invoke("library_cancel_scan", { scanId: scanId() }).catch(() => undefined);
  }
  set({ queue: [] });
}

export function isScanning(): boolean {
  return running;
}

function scanId(): string {
  return `library-${scanCounter}`;
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let item = queued.shift(); item; item = queued.shift()) {
      cancelRequested = false;
      scanCounter += 1;
      const { path, options, done } = item;
      set({
        queue: queued.map((next) => next.path),
        active: { folder: path, phase: "reading", done: 0, total: null, found: 0 },
      });
      const folder = readFolders().find((known) => known.path === path);
      if (folder) {
        const result = await scanOne(folder).catch((error: unknown) => {
          console.warn("[local-library] scan failed", error);
          return emptyResult(folder.path, "failed");
        });
        finish(result, options);
      }
      done();
    }
  } finally {
    running = false;
    set({ active: null });
  }
}

function finish(result: FolderScanResult, options: ScanOptions): void {
  const { folder, summary } = result;
  updateFolder(folder, {
    lastScan: summary,
    ...(summary.status === "ok" ? { lastSuccessAt: summary.at } : {}),
  });
  set({
    results: { ...state.results, [folder]: result },
    last: { result, automatic: options.automatic === true },
  });
}

function emptyResult(folder: string, status: FolderScanStatus): FolderScanResult {
  const summary: FolderScanSummary = {
    at: Date.now(),
    status,
    files: 0,
    added: 0,
    updated: 0,
    moved: 0,
    missing: 0,
    returned: 0,
    skipped: 0,
    issues: 0,
  };
  return {
    folder,
    summary,
    added: [],
    updated: [],
    moved: [],
    skipped: [],
    skippedCounts: {},
    issues: [],
    removedByUser: 0,
  };
}

/** Library folders below this one have their own record and settings. */
function nestedFolders(folder: LibraryFolder): string[] {
  return readFolders()
    .filter((other) => other.path !== folder.path && isInside(other.path, folder.path))
    .map((other) => other.path);
}

function minSizeBytes(own: number | null): number {
  const mb = own ?? loadStoredSettings().localMinFileSizeMb ?? 50;
  return Math.max(0, Math.round(mb)) * BYTES_PER_MB;
}

/** Reads a place on disk with a folder's rules. */
export function readPlace(
  id: string,
  place: string,
  folder: Pick<LibraryFolder, "minSizeMb" | "maxDepth" | "extensions" | "exclude">,
  known: readonly LocalEntry[],
): Promise<ScanReport> {
  return invoke<ScanReport>("library_scan_folder", {
    scanId: id,
    request: {
      folder: place,
      minSizeBytes: minSizeBytes(folder.minSizeMb),
      maxDepth: folder.maxDepth,
      exclude: folder.exclude,
      extensions: folder.extensions,
      known: known.flatMap((entry) =>
        entry.fingerprint && entry.size != null
          ? [
              {
                path: entry.path,
                size: entry.size,
                modified: entry.modified ?? null,
                fingerprint: entry.fingerprint,
              },
            ]
          : [],
      ),
    },
  });
}

async function readFolder(
  id: string,
  folder: LibraryFolder,
  known: readonly LocalEntry[],
): Promise<ScanReport> {
  const nested = nestedFolders(folder);
  const rules = { ...folder, exclude: [...folder.exclude, ...nested] };
  const report = await readPlace(id, folder.path, rules, known);
  if (nested.length === 0) return report;
  const own = new Set(nested.map(localPathKey));
  const skipped = report.skipped.filter((item) => !own.has(localPathKey(item.path)));
  const hidden = report.skipped.length - skipped.length;
  const excluded = (report.skippedCounts.excluded ?? 0) - hidden;
  return { ...report, skipped, skippedCounts: { ...report.skippedCounts, excluded } };
}

/** Entries whose file might have moved into this folder from another one. */
function elsewhereCandidates(
  files: readonly ScannedFile[],
  inFolder: readonly LocalEntry[],
): LocalEntry[] {
  const known = new Set(inFolder.map((entry) => localPathKey(entry.path)));
  const unknown = files.filter((file) => !known.has(localPathKey(file.path)));
  if (unknown.length === 0) return [];
  const prints = new Set(unknown.flatMap((file) => file.fingerprint ?? []));
  const names = new Set(unknown.map((file) => `${file.size}:${file.filename.toLowerCase()}`));
  const own = new Set(inFolder.map((entry) => entry.id));
  return readLocalLibrary().filter(
    (entry) =>
      !own.has(entry.id) &&
      (entry.fingerprint
        ? prints.has(entry.fingerprint)
        : names.has(`${entry.size}:${entry.filename.toLowerCase()}`)),
  );
}

async function scanOne(folder: LibraryFolder): Promise<FolderScanResult> {
  await localLibraryReady();
  const id = scanId();
  const stop = await listen<{
    scanId: string;
    phase: "reading" | "fingerprinting";
    done: number;
    total: number | null;
    found: number;
  }>("harbor://library-scan", ({ payload }) => {
    if (payload.scanId !== id || !state.active) return;
    const { phase, done, total, found } = payload;
    set({ active: { ...state.active, phase, done, total, found } });
  });
  let report: ScanReport;
  const inFolder = readLocalLibrary().filter(
    (entry) => folderFor(entry.path)?.path === folder.path || entry.folder === folder.path,
  );
  try {
    report = await readFolder(id, folder, inFolder);
  } finally {
    stop();
  }
  setFolderAvailable(folder.path, !report.unavailable);
  if (report.unavailable) return emptyResult(folder.path, "unavailable");
  if (report.cancelled || cancelRequested) return emptyResult(folder.path, "cancelled");

  const entries = [...inFolder, ...elsewhereCandidates(report.files, inFolder)];
  const present = new Set(report.files.map((file) => localPathKey(file.path)));
  const unseen = entries.filter((entry) => !present.has(localPathKey(entry.path)));
  const status = await probePaths(unseen.map(({ path, folder: home }) => ({ path, folder: home })));
  const removed = removedLocalPaths();
  const plan = planScan({
    files: report.files,
    entries,
    gone: new Set(unseen.filter((_, i) => status[i] === "missing").map((entry) => entry.id)),
    removed,
  });
  const knownPaths = new Set(entries.map((entry) => localPathKey(entry.path)));
  const removedByUser = report.files.filter((file) => {
    const key = localPathKey(file.path);
    return removed.has(key) && !knownPaths.has(key);
  }).length;

  const rebuild = applyKnown(plan, report.files, entries, folder);
  const added = await buildAll(
    [
      ...plan.added.map((file) => ({ file, isNew: true })),
      ...rebuild.map((file) => ({ file, isNew: false })),
    ],
    folder,
  );
  // Libraries from before v0.7 get their dates filled in once, which is no change on disk.
  const updated = plan.updated.flatMap(({ entry, file }) =>
    entry.modified == null ? [] : [file.path],
  );
  const skipped = Object.values(report.skippedCounts).reduce((sum, n) => sum + n, 0);
  return {
    folder: folder.path,
    summary: {
      at: Date.now(),
      status: cancelRequested ? "cancelled" : report.issueCount > 0 ? "partial" : "ok",
      files: report.files.length,
      added: added.length,
      updated: updated.length,
      moved: plan.moved.length,
      missing: plan.missing.length,
      returned: plan.returned.length,
      skipped,
      issues: report.issueCount,
    },
    added,
    updated,
    moved: plan.moved.map(({ entry, file }) => ({ from: entry.path, to: file.path })),
    skipped: report.skipped,
    skippedCounts: report.skippedCounts,
    issues: report.issues,
    removedByUser,
  };
}

/** What an entry takes over from its file, whatever title it is. */
export function filePatch(file: ScannedFile, folder: string): Partial<LocalEntry> {
  return {
    path: file.path,
    filename: file.filename,
    size: file.size,
    modified: file.modified ?? null,
    ...(file.fingerprint ? { fingerprint: file.fingerprint } : {}),
    nfoModified: file.nfoModified ?? null,
    subtitlePaths: file.subtitlePaths,
    folder,
    missingSince: null,
  };
}

/** A rename that changes what the filename says is worth matching again. */
function renamedMeaning(entry: LocalEntry, file: ScannedFile): boolean {
  if (entry.filename === file.filename) return false;
  const before = parseFilename(entry.filename);
  const after = parseFilename(file.filename);
  return (
    before.title !== after.title ||
    before.year !== after.year ||
    before.season !== after.season ||
    before.episode !== after.episode
  );
}

/**
 * Saves what a scan learned about files already in the library and returns the
 * files whose title has to be looked up again.
 */
function applyKnown(
  plan: ScanPlan,
  files: readonly ScannedFile[],
  entries: readonly LocalEntry[],
  folder: LibraryFolder,
): ScannedFile[] {
  const patches = new Map<string, Partial<LocalEntry>>();
  const rebuild: ScannedFile[] = [];
  const canLookUp = !!loadStoredSettings().tmdbKey?.trim() && navigator.onLine;
  const byPath = new Map(files.map((file) => [localPathKey(file.path), file]));
  const handled = new Set<string>();
  const refresh = ({ entry, file }: Pair) => {
    handled.add(entry.id);
    patches.set(entry.id, filePatch(file, folder.path));
    // A library from before v0.7 has no .nfo date yet; that is not a change.
    const nfoChanged =
      folder.mode !== "tmdb" &&
      entry.modified != null &&
      (entry.nfoModified ?? null) !== (file.nfoModified ?? null) &&
      file.nfoModified != null;
    if (entry.matchLocked && entry.episodeLocked) return;
    if (nfoChanged || renamedMeaning(entry, file) || (entry.pendingMatch && canLookUp))
      rebuild.push(file);
  };
  for (const pair of [...plan.updated, ...plan.moved, ...plan.returned]) refresh(pair);
  const now = Date.now();
  for (const entry of plan.missing) {
    handled.add(entry.id);
    if (entry.missingSince == null) patches.set(entry.id, { missingSince: now });
  }
  for (const entry of entries) {
    if (handled.has(entry.id)) continue;
    const file = byPath.get(localPathKey(entry.path));
    if (!file) continue;
    if (entry.folder !== folder.path) patches.set(entry.id, { folder: folder.path });
    if (entry.pendingMatch && canLookUp && !entry.matchLocked) rebuild.push(file);
  }
  patchLocalEntries(patches);
  return rebuild;
}

/** Builds entries a few at a time, saving as it goes. Returns the paths that were added. */
async function buildAll(
  items: readonly { file: ScannedFile; isNew: boolean }[],
  folder: LibraryFolder,
): Promise<string[]> {
  if (items.length === 0) return [];
  clearSidecarCache();
  let key = loadStoredSettings().tmdbKey?.trim() || null;
  if (!navigator.onLine) key = null;
  const added: string[] = [];
  let batch: LocalEntry[] = [];
  let savedAt = Date.now();
  let failures = 0;
  let next = 0;
  let done = 0;
  const save = () => {
    addLocalEntries(batch);
    batch = [];
    savedAt = Date.now();
  };
  const worker = async () => {
    while (next < items.length && !cancelRequested) {
      const { file, isNew } = items[next];
      next += 1;
      const entry = await buildEntry(file, folder.mode, key);
      if (key && entry.pendingMatch) {
        failures += 1;
        if (failures >= MAX_FAILED_LOOKUPS) key = null;
      } else failures = 0;
      batch.push({ ...entry, folder: folder.path });
      if (isNew) added.push(file.path);
      done += 1;
      if (Date.now() - savedAt >= COMMIT_MS) save();
      if (state.active)
        set({ active: { ...state.active, phase: "matching", done, total: items.length } });
    }
  };
  set({
    active: {
      folder: folder.path,
      phase: "matching",
      done: 0,
      total: items.length,
      found: items.length,
    },
  });
  try {
    await Promise.all(Array.from({ length: LOOKUPS }, worker));
  } finally {
    save();
  }
  return added;
}

function describeEntry(entry: LocalEntry): ScannedFile {
  return {
    path: entry.path,
    filename: entry.filename,
    size: entry.size ?? 0,
    modified: entry.modified,
    fingerprint: entry.fingerprint,
    nfoModified: entry.nfoModified,
    subtitlePaths: entry.subtitlePaths,
  };
}

/** Forgets a correction and lets the .nfo or TMDB decide again. False when neither could. */
export async function matchAgain(ids: readonly string[]): Promise<boolean> {
  const wanted = new Set(ids);
  const targets = readLocalLibrary().filter((entry) => wanted.has(entry.id));
  const key = loadStoredSettings().tmdbKey?.trim() || null;
  clearSidecarCache();
  const built: LocalEntry[] = [];
  for (const entry of targets) {
    const mode = folderFor(entry.path)?.mode ?? null;
    const result = await buildEntry(describeEntry(entry), mode, key);
    if (result.pendingMatch) return false;
    built.push({ ...result, folder: entry.folder });
  }
  patchLocalEntries(
    new Map(targets.map((e) => [e.id, { matchLocked: undefined, episodeLocked: undefined }])),
  );
  addLocalEntries(built);
  return true;
}

/** Looks up titles that were added while TMDB could not be reached. */
export async function retryPendingMatches(): Promise<void> {
  if (running || !navigator.onLine) return;
  let key = loadStoredSettings().tmdbKey?.trim() || null;
  if (!key) return;
  const pending = readLocalLibrary().filter((e) => e.pendingMatch && !e.matchLocked);
  let failures = 0;
  const built: LocalEntry[] = [];
  for (const entry of pending) {
    if (running || failures >= MAX_FAILED_LOOKUPS) break;
    const mode = folderFor(entry.path)?.mode ?? null;
    const result = await buildEntry(describeEntry(entry), mode, key);
    if (result.pendingMatch) failures += 1;
    else {
      failures = 0;
      built.push({ ...result, folder: entry.folder });
    }
    key = loadStoredSettings().tmdbKey?.trim() || null;
    if (!key) break;
  }
  addLocalEntries(built);
}
