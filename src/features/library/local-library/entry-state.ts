import type { LocalEntry } from "@/features/library/local-library";

// Type-only imports keep this module loadable by the store's isolated tests.

/** Library folders whose drive or share is not connected right now. Never saved. */
let unavailable: readonly string[] = [];

export function setUnavailableFolders(folders: readonly string[]): boolean {
  if (folders.length === unavailable.length && folders.every((f) => unavailable.includes(f)))
    return false;
  unavailable = [...folders];
  return true;
}

export function isFolderUnavailable(folder: string | null | undefined): boolean {
  return folder != null && unavailable.includes(folder);
}

/** False for a file that is gone or whose drive is not connected; it cannot be played. */
export function isEntryAvailable(entry: LocalEntry): boolean {
  return entry.missingSince == null && !isFolderUnavailable(entry.folder);
}

/** Fields that say which title a file is. A user's correction owns all of them. */
const IDENTITY_FIELDS = [
  "title",
  "year",
  "type",
  "tmdbId",
  "imdbId",
  "poster",
  "rating",
  "runtime",
  "genres",
  "isAnime",
  "localArt",
  "source",
] as const satisfies readonly (keyof LocalEntry)[];

const EPISODE_FIELDS = [
  "season",
  "episode",
  "episodeEnd",
] as const satisfies readonly (keyof LocalEntry)[];

function hasIdentity(entry: LocalEntry): boolean {
  return entry.tmdbId != null || entry.imdbId != null;
}

/**
 * A rescanned file combined with what the library already knew. The entry keeps
 * its id, so resume and history still find it. A user's correction beats the
 * new result, and a failed or doubtful lookup never replaces a good one.
 */
export function mergeRebuilt(existing: LocalEntry, built: LocalEntry): LocalEntry {
  const merged: LocalEntry = {
    ...built,
    id: existing.id,
    addedAt: existing.addedAt,
    folder: built.folder ?? existing.folder,
    fingerprint: built.fingerprint ?? existing.fingerprint,
    matchLocked: existing.matchLocked,
    episodeLocked: existing.episodeLocked,
  };
  const worse = !hasIdentity(built) || (built.needsReview && !existing.needsReview);
  const keepIdentity = existing.matchLocked || (worse && hasIdentity(existing));
  if (keepIdentity) {
    for (const field of IDENTITY_FIELDS) Object.assign(merged, { [field]: existing[field] });
    merged.needsReview = existing.needsReview;
    merged.pendingMatch = existing.matchLocked ? undefined : built.pendingMatch;
  }
  if (existing.episodeLocked) {
    for (const field of EPISODE_FIELDS) Object.assign(merged, { [field]: existing[field] });
  }
  return merged;
}

/** Short path hashes can collide, and a moved file keeps the id of its old path. */
export function uniqueId(id: string, used: ReadonlySet<string>): string {
  if (!used.has(id)) return id;
  let n = 2;
  while (used.has(`${id}-${n}`)) n += 1;
  return `${id}-${n}`;
}
