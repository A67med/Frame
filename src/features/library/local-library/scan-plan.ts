import type { LocalEntry } from "@/features/library/local-library";
import type { ScannedFile } from "@/features/library/local-library/scan-types";
import { localPathKey } from "@/features/library/local-library/removals";

export type Pair = { entry: LocalEntry; file: ScannedFile };

export type ScanPlan = {
  /** Files the library has never seen. */
  added: ScannedFile[];
  /** Known paths whose size, date, subtitles or .nfo changed. */
  updated: Pair[];
  /** Known files found under a new path. */
  moved: Pair[];
  /** Entries whose file is confirmed gone and was not found elsewhere. */
  missing: LocalEntry[];
  /** Files that were missing and are back at their old path. */
  returned: Pair[];
  unchanged: number;
};

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key == null) continue;
    const list = out.get(key);
    if (list) list.push(item);
    else out.set(key, [item]);
  }
  return out;
}

/**
 * Pairs files that are gone from their old path with files that just appeared.
 * Content decides first. Entries scanned before content was recorded can only
 * be paired by an unambiguous name and size, never by name alone.
 */
export function matchMoved(gone: readonly LocalEntry[], fresh: readonly ScannedFile[]): Pair[] {
  const pairs: Pair[] = [];
  const usedFiles = new Set<ScannedFile>();
  const usedEntries = new Set<LocalEntry>();
  const take = (entry: LocalEntry, file: ScannedFile) => {
    pairs.push({ entry, file });
    usedEntries.add(entry);
    usedFiles.add(file);
  };
  const sameName = (entry: LocalEntry, file: ScannedFile) =>
    entry.filename.toLowerCase() === file.filename.toLowerCase();

  const files = groupBy(fresh, (file) => file.fingerprint ?? null);
  for (const [print, entries] of groupBy(gone, (entry) => entry.fingerprint ?? null)) {
    const candidates = files.get(print);
    if (!candidates) continue;
    for (const entry of entries) {
      const file = candidates.find((f) => !usedFiles.has(f) && sameName(entry, f));
      if (file) take(entry, file);
    }
    // What is left has the same content, so any pairing is right.
    for (const entry of entries) {
      if (usedEntries.has(entry)) continue;
      const file = candidates.find((f) => !usedFiles.has(f));
      if (file) take(entry, file);
    }
  }

  const nameSize = (name: string, size: number | null | undefined) =>
    size == null ? null : `${size}:${name.toLowerCase()}`;
  const byNameSize = groupBy(
    fresh.filter((file) => !usedFiles.has(file)),
    (file) => nameSize(file.filename, file.size),
  );
  const unprinted = gone.filter((entry) => !usedEntries.has(entry));
  for (const [key, entries] of groupBy(unprinted, (e) => nameSize(e.filename, e.size))) {
    const candidates = byNameSize.get(key);
    if (entries.length !== 1 || candidates?.length !== 1) continue;
    const [entry] = entries;
    const [file] = candidates;
    if (entry.fingerprint && file.fingerprint && entry.fingerprint !== file.fingerprint) continue;
    take(entry, file);
  }
  return pairs;
}

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function differs(entry: LocalEntry, file: ScannedFile): boolean {
  return (
    (entry.size ?? null) !== file.size ||
    (entry.modified ?? null) !== (file.modified ?? null) ||
    (entry.nfoModified ?? null) !== (file.nfoModified ?? null) ||
    (file.fingerprint != null && entry.fingerprint !== file.fingerprint) ||
    !sameList(entry.subtitlePaths, file.subtitlePaths)
  );
}

/**
 * Compares a folder's files with the library. `gone` holds the ids of entries
 * whose file was checked and is not there; an unreadable folder or an unplugged
 * drive never puts an entry in it.
 */
export function planScan({
  files,
  entries,
  gone,
  removed,
}: {
  files: readonly ScannedFile[];
  entries: readonly LocalEntry[];
  gone: ReadonlySet<string>;
  removed: ReadonlySet<string>;
}): ScanPlan {
  const byPath = new Map(entries.map((entry) => [localPathKey(entry.path), entry]));
  const plan: ScanPlan = {
    added: [],
    updated: [],
    moved: [],
    missing: [],
    returned: [],
    unchanged: 0,
  };
  const fresh: ScannedFile[] = [];
  const present = new Set<string>();
  for (const file of files) {
    const key = localPathKey(file.path);
    const entry = byPath.get(key);
    if (!entry) {
      if (!removed.has(key)) fresh.push(file);
      continue;
    }
    present.add(entry.id);
    if (entry.missingSince != null) plan.returned.push({ entry, file });
    else if (differs(entry, file)) plan.updated.push({ entry, file });
    else plan.unchanged += 1;
  }
  const lost = entries.filter((entry) => gone.has(entry.id) && !present.has(entry.id));
  plan.moved = matchMoved(lost, fresh);
  const movedIds = new Set(plan.moved.map((pair) => pair.entry.id));
  const movedFiles = new Set(plan.moved.map((pair) => pair.file));
  plan.missing = lost.filter((entry) => !movedIds.has(entry.id));
  plan.added = fresh.filter((file) => !movedFiles.has(file));
  return plan;
}

/** `path` with its library folder replaced, or null when it is not below it. */
export function rebase(path: string, from: string, to: string): string | null {
  const root = from.replace(/[\\/]+$/, "");
  const rest = path.slice(root.length);
  if (localPathKey(path.slice(0, root.length)) !== localPathKey(root) || !/^[\\/]/.test(rest))
    return null;
  return `${to.replace(/[\\/]+$/, "")}${rest}`;
}

/**
 * Pairs a folder's entries with the files found where the user says it is now.
 * The same relative path wins, then content, then a unique name and size.
 */
export function matchRelocated(
  entries: readonly LocalEntry[],
  files: readonly ScannedFile[],
  from: string,
  to: string,
): Pair[] {
  const byPath = new Map(files.map((file) => [localPathKey(file.path), file]));
  const pairs: Pair[] = [];
  const used = new Set<ScannedFile>();
  const rest: LocalEntry[] = [];
  for (const entry of entries) {
    const target = rebase(entry.path, from, to);
    const file = target ? byPath.get(localPathKey(target)) : undefined;
    const contradicts =
      file?.fingerprint != null &&
      entry.fingerprint != null &&
      file.fingerprint !== entry.fingerprint;
    if (file && !contradicts) {
      used.add(file);
      pairs.push({ entry, file });
    } else rest.push(entry);
  }
  return [
    ...pairs,
    ...matchMoved(
      rest,
      files.filter((file) => !used.has(file)),
    ),
  ];
}
