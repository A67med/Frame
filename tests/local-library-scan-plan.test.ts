import assert from "node:assert/strict";
import test from "node:test";
import type { LocalEntry } from "../src/features/library/local-library.ts";
import { findDuplicates } from "../src/features/library/local-library/duplicates.ts";
import { mergeRebuilt, uniqueId } from "../src/features/library/local-library/entry-state.ts";
import {
  matchRelocated,
  planScan,
  rebase,
} from "../src/features/library/local-library/scan-plan.ts";
import type { ScannedFile } from "../src/features/library/local-library/scan-types.ts";

function entry(path: string, patch: Partial<LocalEntry> = {}): LocalEntry {
  const filename = path.split("/").pop()!;
  return {
    id: `id-${filename}`,
    path,
    filename,
    title: filename,
    type: "movie",
    year: null,
    addedAt: 1,
    size: 100,
    modified: 1,
    nfoModified: null,
    fingerprint: `print-${filename}`,
    folder: "/movies",
    ...patch,
  };
}

function file(path: string, patch: Partial<ScannedFile> = {}): ScannedFile {
  const filename = path.split("/").pop()!;
  return {
    path,
    filename,
    size: 100,
    modified: 1,
    nfoModified: null,
    fingerprint: `print-${filename}`,
    subtitlePaths: [],
    ...patch,
  };
}

function plan(
  files: ScannedFile[],
  entries: LocalEntry[],
  gone: LocalEntry[] = [],
  removed = [""],
) {
  return planScan({
    files,
    entries,
    gone: new Set(gone.map((e) => e.id)),
    removed: new Set(removed),
  });
}

test("a repeated scan of the same files changes nothing", () => {
  const entries = [entry("/movies/a.mkv"), entry("/movies/b.mkv")];
  const result = plan([file("/movies/a.mkv"), file("/movies/b.mkv")], entries);
  assert.equal(result.unchanged, 2);
  assert.deepEqual(
    [result.added, result.updated, result.moved, result.missing, result.returned],
    [[], [], [], [], []],
  );
});

test("new, changed and removed files are told apart", () => {
  const a = entry("/movies/a.mkv");
  const gone = entry("/movies/gone.mkv");
  const result = plan(
    [file("/movies/a.mkv", { size: 200 }), file("/movies/new.mkv"), file("/movies/hidden.mkv")],
    [a, gone],
    [gone],
    ["/movies/hidden.mkv"],
  );
  assert.deepEqual(
    result.added.map((f) => f.path),
    ["/movies/new.mkv"],
  );
  assert.deepEqual(
    result.updated.map((p) => p.entry.id),
    [a.id],
  );
  assert.deepEqual(result.missing, [gone]);
});

test("a file that was not found but not confirmed gone is never called missing", () => {
  const unreadable = entry("/movies/locked/a.mkv");
  assert.deepEqual(plan([], [unreadable]).missing, []);
});

test("a renamed file is recognised by its content", () => {
  const old = entry("/movies/old name.mkv", { fingerprint: "same" });
  const result = plan([file("/movies/New Name.mkv", { fingerprint: "same" })], [old], [old]);
  assert.equal(result.moved.length, 1);
  assert.equal(result.moved[0].entry, old);
  assert.deepEqual([result.added, result.missing], [[], []]);
});

test("identical copies that moved keep their own names", () => {
  const a = entry("/movies/a.mkv", { fingerprint: "same" });
  const b = entry("/movies/b.mkv", { fingerprint: "same" });
  const result = plan(
    [file("/new/b.mkv", { fingerprint: "same" }), file("/new/a.mkv", { fingerprint: "same" })],
    [a, b],
    [a, b],
  );
  assert.deepEqual(result.moved.map((p) => [p.entry.filename, p.file.filename]).sort(), [
    ["a.mkv", "a.mkv"],
    ["b.mkv", "b.mkv"],
  ]);
});

test("libraries without recorded content move only on an unambiguous name and size", () => {
  const old = entry("/movies/episode.mkv", { fingerprint: undefined });
  const moved = plan([file("/tv/episode.mkv")], [old], [old]);
  assert.equal(moved.moved.length, 1);

  const ambiguous = plan([file("/tv/1/episode.mkv"), file("/tv/2/episode.mkv")], [old], [old]);
  assert.equal(ambiguous.moved.length, 0);
  assert.equal(ambiguous.missing.length, 1);

  const other = plan([file("/tv/episode.mkv", { size: 101 })], [old], [old]);
  assert.equal(other.moved.length, 0);
});

test("different content is never a move, whatever the name", () => {
  const old = entry("/movies/a.mkv", { fingerprint: "one" });
  const result = plan([file("/tv/a.mkv", { fingerprint: "two" })], [old], [old]);
  assert.equal(result.moved.length, 0);
});

test("a missing file that is back at its place returns", () => {
  const back = entry("/movies/a.mkv", { missingSince: 5 });
  assert.equal(plan([file("/movies/a.mkv")], [back]).returned.length, 1);
});

test("Windows paths compare without case", () => {
  const known = entry("D:\\Movies\\A.mkv", { filename: "A.mkv" });
  const seen = file("d:\\movies\\a.mkv", { fingerprint: known.fingerprint });
  assert.equal(plan([seen], [known]).unchanged, 1);
});

test("a relocated folder pairs by relative path, then by content", () => {
  const inPlace = entry("D:\\Movies\\Show\\e1.mkv", { filename: "e1.mkv" });
  const renamed = entry("D:\\Movies\\old.mkv", { filename: "old.mkv", fingerprint: "x" });
  const replaced = entry("D:\\Movies\\r.mkv", { filename: "r.mkv", fingerprint: "was" });
  const files = [
    file("E:\\Films\\Show\\e1.mkv", { filename: "e1.mkv", fingerprint: inPlace.fingerprint }),
    file("E:\\Films\\new.mkv", { filename: "new.mkv", fingerprint: "x" }),
    file("E:\\Films\\r.mkv", { filename: "r.mkv", fingerprint: "is" }),
  ];
  const pairs = matchRelocated([inPlace, renamed, replaced], files, "D:\\Movies", "E:\\Films\\");
  assert.deepEqual(
    pairs.map((p) => [p.entry.filename, p.file.filename]),
    [
      ["e1.mkv", "e1.mkv"],
      ["old.mkv", "new.mkv"],
    ],
  );
  assert.equal(rebase("D:\\Movies2\\a.mkv", "D:\\Movies", "E:\\Films"), null);
});

test("a correction survives rescans and beats every other source", () => {
  const corrected = entry("/movies/a.mkv", {
    title: "Right",
    tmdbId: 1,
    matchLocked: true,
    addedAt: 7,
  });
  const rebuilt = entry("/movies/a.mkv", { id: "other", title: "Wrong", tmdbId: 2, size: 300 });
  const merged = mergeRebuilt(corrected, rebuilt);
  assert.deepEqual(
    [merged.id, merged.addedAt, merged.title, merged.tmdbId, merged.matchLocked, merged.size],
    [corrected.id, 7, "Right", 1, true, 300],
  );
});

test("an episode number set by hand stays while the title may improve", () => {
  const set = entry("/tv/a.mkv", { type: "show", season: 2, episode: 9, episodeLocked: true });
  const merged = mergeRebuilt(
    set,
    entry("/tv/a.mkv", { type: "show", season: 1, episode: 1, title: "Show", tmdbId: 3 }),
  );
  assert.deepEqual([merged.season, merged.episode, merged.title], [2, 9, "Show"]);
});

test("a failed or doubtful lookup does not replace a good match", () => {
  const good = entry("/movies/a.mkv", { title: "Good", tmdbId: 1 });
  const offline = entry("/movies/a.mkv", { title: "a", pendingMatch: true });
  assert.equal(mergeRebuilt(good, offline).title, "Good");
  const doubtful = entry("/movies/a.mkv", { title: "a", tmdbId: 9, needsReview: true });
  assert.equal(mergeRebuilt(good, doubtful).tmdbId, 1);
  const better = entry("/movies/a.mkv", { title: "Better", tmdbId: 2 });
  assert.equal(mergeRebuilt(good, better).tmdbId, 2);
});

test("colliding ids are made unique", () => {
  assert.equal(uniqueId("local-a", new Set(["b"])), "local-a");
  assert.equal(uniqueId("local-a", new Set(["local-a", "local-a-2"])), "local-a-3");
});

test("copies and versions are separate, and doubtful titles are not compared", () => {
  const copyA = entry("/m/a.mkv", { fingerprint: "same", tmdbId: 1, title: "Film" });
  const copyB = entry("/m/a copy.mkv", { fingerprint: "same", tmdbId: 1, title: "Film" });
  const encode = entry("/m/a.2160p.mkv", { fingerprint: "other", tmdbId: 1, title: "Film" });
  const doubtful = entry("/m/x.mkv", { tmdbId: 1, needsReview: true });
  const missing = entry("/m/y.mkv", { fingerprint: "same", missingSince: 1 });
  const groups = findDuplicates([copyA, copyB, encode, doubtful, missing]);
  assert.deepEqual(
    groups.map((g) => [g.kind, g.entries.length, g.extraBytes]),
    [
      ["identical", 2, 100],
      ["versions", 3, 0],
    ],
  );
});

test("two episodes of a show are not duplicates of each other", () => {
  const base = { type: "show" as const, tmdbId: 5, season: 1 };
  const groups = findDuplicates([
    entry("/tv/1.mkv", { ...base, episode: 1 }),
    entry("/tv/2.mkv", { ...base, episode: 2 }),
  ]);
  assert.deepEqual(groups, []);
});
