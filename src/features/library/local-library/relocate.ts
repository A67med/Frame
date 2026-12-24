import { invoke } from "@tauri-apps/api/core";
import {
  dropLocalEntries,
  patchLocalEntries,
  readLocalLibrary,
  type LocalEntry,
} from "@/features/library/local-library";
import {
  folderFor,
  isInside,
  readFolders,
  replaceFolderPath,
  type LibraryFolder,
} from "@/features/library/local-library/folders";
import { localPathKey } from "@/features/library/local-library/removals";
import { matchRelocated, rebase, type Pair } from "@/features/library/local-library/scan-plan";
import {
  filePatch,
  readPlace,
  scanFolders,
  setFolderAvailable,
} from "@/features/library/local-library/scan-service";
import type { ScannedFile } from "@/features/library/local-library/scan-types";

export type Relocation = {
  from: LibraryFolder;
  to: string;
  pairs: Pair[];
  /** Titles with no file in the new place. */
  unmatched: number;
};

/** Entries take over the file; an entry already added for that file gives way. */
function reconnect(pairs: readonly Pair[], folderOf: (file: ScannedFile) => string): void {
  const kept = new Set(pairs.map((pair) => pair.entry.id));
  const paths = new Set(pairs.map((pair) => localPathKey(pair.file.path)));
  dropLocalEntries(
    new Set(
      readLocalLibrary()
        .filter((entry) => !kept.has(entry.id) && paths.has(localPathKey(entry.path)))
        .map((entry) => entry.id),
    ),
  );
  patchLocalEntries(
    new Map(pairs.map(({ entry, file }) => [entry.id, filePatch(file, folderOf(file))])),
  );
}

/** Finds a library folder's files in the place the user says they are now. Changes nothing. */
export async function planRelocation(from: LibraryFolder, to: string): Promise<Relocation | null> {
  const entries = readLocalLibrary().filter((entry) => folderFor(entry.path)?.path === from.path);
  // A copied or remounted folder keeps sizes and dates, so nothing is read twice.
  const known = entries.flatMap((entry) => {
    const path = rebase(entry.path, from.path, to);
    return path ? [{ ...entry, path }] : [];
  });
  const report = await readPlace("relocate", to, { ...from, exclude: [] }, known);
  if (report.unavailable || report.cancelled) return null;
  const pairs = matchRelocated(entries, report.files, from.path, to);
  return { from, to, pairs, unmatched: entries.length - pairs.length };
}

/** Points the folder and its titles at the new place, then scans it for anything else. */
export async function applyRelocation({ from, to, pairs }: Relocation): Promise<void> {
  const target = replaceFolderPath(from.path, to);
  reconnect(pairs, () => target);
  setFolderAvailable(from.path, true);
  setFolderAvailable(target, true);
  await scanFolders([target]);
}

export type FileRelocation =
  | { kind: "ready" | "different"; entry: LocalEntry; file: ScannedFile }
  | { kind: "unreadable" };

/** Checks whether a picked file is the missing one or merely another file. */
export async function checkRelocatedFile(entry: LocalEntry, path: string): Promise<FileRelocation> {
  const file = await invoke<ScannedFile | null>("library_describe_file", { path });
  if (!file) return { kind: "unreadable" };
  const same = entry.fingerprint
    ? entry.fingerprint === file.fingerprint
    : entry.size == null || entry.size === file.size;
  return { kind: same ? "ready" : "different", entry, file };
}

export function applyRelocatedFile(entry: LocalEntry, file: ScannedFile): void {
  reconnect([{ entry, file }], () => folderFor(file.path)?.path ?? entry.folder ?? "");
}

/** Missing titles whose file is somewhere below a folder the user picked. */
export async function findMissingIn(place: string): Promise<Pair[]> {
  const missing = readLocalLibrary().filter((entry) => entry.missingSince != null);
  const rules = readFolders().find((folder) => isInside(place, folder.path));
  const report = await readPlace(
    "relocate",
    place,
    { maxDepth: null, minSizeMb: 0, extensions: rules?.extensions ?? null, exclude: [] },
    [],
  );
  return matchRelocated(missing, report.files, place, place);
}

export function reconnectMissing(pairs: readonly Pair[]): void {
  reconnect(pairs, (file) => folderFor(file.path)?.path ?? file.path.replace(/[\\/][^\\/]*$/, ""));
}
