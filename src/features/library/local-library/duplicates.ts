import type { LocalEntry } from "@/features/library/local-library";
import { localGroupKey } from "@/features/library/local-library/group-key";

export type DuplicateGroup = {
  key: string;
  /** Copies of one file, or different files of the same movie or episode. */
  kind: "identical" | "versions";
  entries: LocalEntry[];
  /** Space the extra identical copies take. Different versions waste nothing. */
  extraBytes: number;
};

/**
 * Files that may be there twice. Only equal size and sampled content count as
 * identical; the same title in another encode or edition is listed as a
 * version, because keeping both is often intended.
 */
export function findDuplicates(entries: readonly LocalEntry[]): DuplicateGroup[] {
  const present = entries.filter((entry) => entry.missingSince == null);
  const byContent = new Map<string, LocalEntry[]>();
  const byTitle = new Map<string, LocalEntry[]>();
  const push = (map: Map<string, LocalEntry[]>, key: string, entry: LocalEntry) => {
    const list = map.get(key);
    if (list) list.push(entry);
    else map.set(key, [entry]);
  };
  for (const entry of present) {
    if (entry.fingerprint) push(byContent, entry.fingerprint, entry);
    // An unidentified file may only look like the same title.
    if (!entry.needsReview && (entry.tmdbId != null || entry.imdbId))
      push(byTitle, localGroupKey(entry), entry);
  }
  const groups: DuplicateGroup[] = [];
  for (const [key, list] of byContent) {
    if (list.length < 2) continue;
    groups.push({
      key: `same:${key}`,
      kind: "identical",
      entries: list,
      extraBytes: (list[0].size ?? 0) * (list.length - 1),
    });
  }
  for (const [key, list] of byTitle) {
    const contents = new Set(list.map((entry) => entry.fingerprint ?? entry.path));
    if (contents.size < 2) continue;
    groups.push({ key: `title:${key}`, kind: "versions", entries: list, extraBytes: 0 });
  }
  return groups.sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === "identical" ? -1 : 1) ||
      b.extraBytes - a.extraBytes ||
      a.entries[0].title.localeCompare(b.entries[0].title),
  );
}
