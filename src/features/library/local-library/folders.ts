import { useSyncExternalStore } from "react";
import { setItemWithRecovery } from "@/lib/storage-recovery";
import { localPathKey } from "@/features/library/local-library/removals";
import type { FolderScanSummary, ScanMode } from "@/features/library/local-library/scan-types";

const KEY = "harbor.library.folders.v1";

export type LibraryFolder = {
  path: string;
  addedAt: number;
  /** Null uses a .nfo when there is one and TMDB otherwise. */
  mode: ScanMode | null;
  /** Levels below the folder to read. Null reads all of them. */
  maxDepth: number | null;
  /** Null uses the size from Settings. */
  minSizeMb: number | null;
  /** Null uses Frame's own list of video types. */
  extensions: string[] | null;
  exclude: string[];
  /** Whether changes on disk start a scan. */
  watch: boolean;
  lastScan?: FolderScanSummary | null;
  lastSuccessAt?: number | null;
};

const subscribers = new Set<() => void>();
let cache: LibraryFolder[] | null = null;

export function newFolder(path: string, now: number = Date.now()): LibraryFolder {
  return {
    path,
    addedAt: now,
    mode: null,
    maxDepth: null,
    minSizeMb: null,
    extensions: null,
    exclude: [],
    watch: true,
  };
}

function positive(value: unknown, min: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min
    ? Math.round(value)
    : null;
}

export function parseExtensions(text: string): string[] | null {
  const list = text
    .split(/[\s,;]+/)
    .map((ext) => ext.replace(/^[*.]+/, "").toLowerCase())
    .filter((ext) => /^[a-z0-9]{1,8}$/.test(ext));
  return list.length > 0 ? [...new Set(list)] : null;
}

/** One saved folder with anything unusable replaced by its default. */
function sanitize(value: unknown): LibraryFolder | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<LibraryFolder>;
  if (typeof raw.path !== "string" || !raw.path.trim()) return null;
  const extensions = Array.isArray(raw.extensions)
    ? parseExtensions(raw.extensions.filter((ext) => typeof ext === "string").join(" "))
    : null;
  return {
    path: raw.path,
    addedAt: positive(raw.addedAt, 0) ?? 0,
    mode: raw.mode === "tmdb" || raw.mode === "nfo" ? raw.mode : null,
    maxDepth: positive(raw.maxDepth, 0),
    minSizeMb: positive(raw.minSizeMb, 0),
    extensions,
    exclude: Array.isArray(raw.exclude)
      ? raw.exclude.filter((path): path is string => typeof path === "string")
      : [],
    watch: raw.watch !== false,
    lastScan: raw.lastScan && typeof raw.lastScan === "object" ? raw.lastScan : null,
    lastSuccessAt: positive(raw.lastSuccessAt, 0),
  };
}

export function parseFolders(text: string | null): LibraryFolder[] {
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    if (!Array.isArray(value)) return [];
    const byKey = new Map<string, LibraryFolder>();
    for (const item of value) {
      const folder = sanitize(item);
      if (folder) byKey.set(localPathKey(folder.path), folder);
    }
    return [...byKey.values()];
  } catch {
    return [];
  }
}

export function readFolders(): LibraryFolder[] {
  if (!cache) {
    try {
      cache = parseFolders(localStorage.getItem(KEY));
    } catch {
      cache = [];
    }
  }
  return cache;
}

function save(next: LibraryFolder[]): void {
  cache = next;
  if (!setItemWithRecovery(KEY, JSON.stringify(next)))
    console.error("[local-library] could not save library folders");
  for (const notify of subscribers) notify();
}

export function subscribeFolders(notify: () => void): () => void {
  subscribers.add(notify);
  return () => void subscribers.delete(notify);
}

export function useLibraryFolders(): LibraryFolder[] {
  return useSyncExternalStore(subscribeFolders, readFolders);
}

/** True when `path` is `folder` or lies below it. */
export function isInside(path: string, folder: string): boolean {
  const child = localPathKey(path);
  const parent = localPathKey(folder).replace(/[\\/]+$/, "");
  return child === parent || child.startsWith(`${parent}/`) || child.startsWith(`${parent}\\`);
}

/** The deepest library folder that holds a path. */
export function folderFor(
  path: string,
  folders: readonly LibraryFolder[] = readFolders(),
): LibraryFolder | null {
  return (
    folders
      .filter((folder) => isInside(path, folder.path))
      .sort((a, b) => b.path.length - a.path.length)[0] ?? null
  );
}

/** Adds a folder, or returns the one that already covers it. */
export function addFolder(path: string): { folder: LibraryFolder; added: boolean } {
  const covering = folderFor(path);
  if (covering && !covering.exclude.some((excluded) => isInside(path, excluded)))
    return { folder: covering, added: false };
  const folder = newFolder(path);
  save([...readFolders(), folder]);
  return { folder, added: true };
}

export function updateFolder(path: string, patch: Partial<LibraryFolder>): void {
  const key = localPathKey(path);
  let changed = false;
  const next = readFolders().map((folder) => {
    if (localPathKey(folder.path) !== key) return folder;
    changed = true;
    return { ...folder, ...patch };
  });
  if (changed) save(next);
}

export function forgetFolder(path: string): void {
  const key = localPathKey(path);
  save(readFolders().filter((folder) => localPathKey(folder.path) !== key));
}

/**
 * Libraries from before folders had their own record only name them on each
 * file. They keep the matching method that was chosen for all folders then.
 */
export function adoptFolders(
  entries: readonly { folder?: string; addedAt: number }[],
  mode: ScanMode | null = null,
): void {
  const known = new Set(readFolders().map((folder) => localPathKey(folder.path)));
  const adopted = new Map<string, LibraryFolder>();
  for (const entry of entries) {
    if (!entry.folder) continue;
    const key = localPathKey(entry.folder);
    if (known.has(key)) continue;
    const seen = adopted.get(key);
    if (seen) seen.addedAt = Math.min(seen.addedAt, entry.addedAt);
    else adopted.set(key, { ...newFolder(entry.folder, entry.addedAt), mode });
  }
  if (adopted.size > 0) save([...readFolders(), ...adopted.values()]);
}

/** Moves a folder's record to a new path and returns the folder now covering it. */
export function replaceFolderPath(from: string, to: string): string {
  const fromKey = localPathKey(from);
  const others = readFolders().filter((folder) => localPathKey(folder.path) !== fromKey);
  const covering = folderFor(to, others);
  if (covering) {
    save(others);
    return covering.path;
  }
  save(
    readFolders().map((folder) =>
      localPathKey(folder.path) === fromKey
        ? {
            ...folder,
            path: to,
            exclude: folder.exclude.map((path) =>
              isInside(path, from) ? to + path.slice(from.length) : path,
            ),
          }
        : folder,
    ),
  );
  return to;
}
