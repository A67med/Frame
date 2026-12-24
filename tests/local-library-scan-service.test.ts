import assert from "node:assert/strict";
import test from "node:test";
import { localLibraryHarness, videoFile as video } from "./helpers/local-library-harness.ts";

async function scanned(options?: Parameters<typeof localLibraryHarness>[0]) {
  const h = localLibraryHarness(options);
  h.disk.set("/movies", [video("/movies/a.mkv"), video("/movies/b.mkv")]);
  h.folders.addFolder("/movies");
  await h.service.scanFolders(["/movies"]);
  h.looked.length = 0;
  return h;
}

const summary = (h: ReturnType<typeof localLibraryHarness>, folder = "/movies") =>
  h.folders.readFolders().find((f: { path: string }) => f.path === folder).lastScan;

test("a second scan looks nothing up and changes nothing", async () => {
  const h = await scanned();
  const before = h.library.readLocalLibrary();
  await h.service.scanFolders(["/movies"]);
  assert.deepEqual(h.looked, []);
  assert.equal(h.library.readLocalLibrary(), before);
  assert.equal(summary(h).status, "ok");
  const { known } = h.calls.findLast((c) => c.command === "library_scan_folder")!.args.request;
  assert.equal(known.length, 2, "known files are passed on so they are not read again");
});

test("only new files are looked up", async () => {
  const h = await scanned();
  h.disk.get("/movies")!.push(video("/movies/c.mkv"));
  await h.service.scanFolders(["/movies"]);
  assert.deepEqual(h.looked, ["/movies/c.mkv"]);
  assert.equal(summary(h).added, 1);
});

test("a renamed file keeps its id and correction", async () => {
  const h = await scanned();
  const before = h.find("/movies/a.mkv");
  h.library.updateLocalEntry(before.id, { title: "Mine", tmdbId: 7, matchLocked: true });
  h.disk.set("/movies", [
    video("/movies/sub/Renamed.mkv", { fingerprint: before.fingerprint }),
    video("/movies/b.mkv"),
  ]);
  await h.service.scanFolders(["/movies"]);
  const after = h.find("/movies/sub/Renamed.mkv");
  assert.deepEqual([after.id, after.title, after.tmdbId], [before.id, "Mine", 7]);
  assert.equal(h.library.readLocalLibrary().length, 2);
  assert.equal(summary(h).moved, 1);
});

test("a file moved to another library folder is followed there", async () => {
  const h = await scanned();
  const before = h.find("/movies/a.mkv");
  h.disk.set("/movies", [video("/movies/b.mkv")]);
  h.disk.set("/archive", [video("/archive/a.mkv")]);
  h.folders.addFolder("/archive");
  await h.service.scanFolders(["/archive"]);
  assert.equal(h.find("/archive/a.mkv").id, before.id);
  assert.equal(h.find("/archive/a.mkv").folder, "/archive");
  assert.deepEqual(h.paths(), ["/archive/a.mkv", "/movies/b.mkv"]);
});

test("a copy in another folder is added beside the original", async () => {
  const h = await scanned();
  h.disk.set("/archive", [video("/archive/a.mkv")]);
  h.folders.addFolder("/archive");
  await h.service.scanFolders(["/archive"]);
  assert.equal(h.library.readLocalLibrary().length, 3);
});

test("a deleted file is kept as missing, cannot be played, and comes back", async () => {
  const h = await scanned();
  const { id, tmdbId } = h.find("/movies/a.mkv");
  h.disk.set("/movies", [video("/movies/b.mkv")]);
  await h.service.scanFolders(["/movies"]);
  assert.ok(h.find("/movies/a.mkv").missingSince);
  assert.equal(h.library.findLocalMovie(tmdbId), null);
  h.disk.get("/movies")!.push(video("/movies/a.mkv"));
  await h.service.scanFolders(["/movies"]);
  assert.equal(h.find("/movies/a.mkv").missingSince, null);
  assert.equal(h.library.findLocalMovie(tmdbId).id, id);
});

test("an unplugged drive marks nothing missing and is remembered as unavailable", async () => {
  const h = await scanned();
  const { tmdbId } = h.find("/movies/a.mkv");
  h.disk.delete("/movies");
  await h.service.scanFolders(["/movies"]);
  assert.equal(h.find("/movies/a.mkv").missingSince, undefined);
  assert.deepEqual(h.service.readScanState().unavailable, ["/movies"]);
  assert.equal(h.library.findLocalMovie(tmdbId), null, "a file that is not there is not offered");
  assert.equal(summary(h).status, "unavailable");
  assert.ok(h.folders.readFolders()[0].lastSuccessAt, "the last good scan is still known");
});

test("files in a folder that cannot be read are not missing", async () => {
  const h = await scanned();
  h.locked.add("/movies/a.mkv");
  await h.service.scanFolders(["/movies"]);
  assert.equal(h.find("/movies/a.mkv").missingSince, undefined);
  assert.equal(summary(h).status, "partial");
});

test("offline files are added at once and matched when TMDB answers", async () => {
  const h = await scanned({ online: false });
  assert.deepEqual(h.paths(), ["/movies/a.mkv", "/movies/b.mkv"]);
  assert.equal(h.find("/movies/a.mkv").pendingMatch, true);
  await h.service.scanFolders(["/movies"]);
  assert.deepEqual(h.looked, [], "nothing is asked while offline");
  h.navigator.onLine = true;
  await h.service.retryPendingMatches();
  assert.equal(h.find("/movies/a.mkv").pendingMatch, undefined);
  assert.equal(h.find("/movies/a.mkv").title, "Title a.mkv");
});

test("stopping keeps what is there and marks nothing missing", async () => {
  const h = await scanned();
  h.disk.set("/movies", []);
  h.onScan(() => h.service.cancelScan());
  await h.service.scanFolders(["/movies"]);
  h.onScan(null);
  assert.equal(h.find("/movies/a.mkv").missingSince, undefined);
  assert.equal(summary(h).status, "cancelled");
  await h.service.scanFolders(["/movies"]);
  assert.ok(h.find("/movies/a.mkv").missingSince);
});

test("removed files stay out until the folder is added again", async () => {
  const h = await scanned();
  h.library.removeLocalEntry(h.find("/movies/a.mkv").id);
  await h.service.scanFolders(["/movies"]);
  assert.deepEqual(h.paths(), ["/movies/b.mkv"]);
  assert.equal(h.service.readScanState().results["/movies"].removedByUser, 1);
  h.removals.restoreRemovedBelow("/movies");
  await h.service.scanFolders(["/movies"]);
  assert.deepEqual(h.paths(), ["/movies/a.mkv", "/movies/b.mkv"]);
});

test("libraries from before folder records are adopted and filled in quietly", async () => {
  const h = localLibraryHarness();
  h.library.addLocalEntries([
    {
      id: "old",
      path: "/movies/a.mkv",
      filename: "a.mkv",
      title: "Old title",
      type: "movie",
      year: null,
      tmdbId: 5,
      folder: "/movies",
      addedAt: 3,
    },
  ]);
  h.disk.set("/movies", [video("/movies/a.mkv", { nfoModified: 9 })]);
  const [folder] = await h.service.prepareFolders();
  assert.deepEqual([folder.path, folder.addedAt], ["/movies", 3]);
  await h.service.scanFolders(["/movies"]);
  const entry = h.find("/movies/a.mkv");
  assert.deepEqual([entry.id, entry.title, entry.fingerprint], ["old", "Old title", "print:a.mkv"]);
  assert.deepEqual(h.looked, []);
  assert.equal(summary(h).updated, 0);
});

test("an edited .nfo is read again unless the title was corrected by hand", async () => {
  const h = await scanned();
  h.library.updateLocalEntry(h.find("/movies/b.mkv").id, {
    title: "Mine",
    tmdbId: 1,
    matchLocked: true,
  });
  h.disk.set("/movies", [
    video("/movies/a.mkv", { nfoModified: 5 }),
    video("/movies/b.mkv", { nfoModified: 5 }),
  ]);
  await h.service.scanFolders(["/movies"]);
  assert.ok(h.looked.includes("/movies/a.mkv"));
  assert.equal(h.find("/movies/b.mkv").title, "Mine");
});

test("nested library folders are scanned with their own rules only", async () => {
  const h = localLibraryHarness();
  h.disk.set("/media/tv", [video("/media/tv/e.mkv")]);
  h.disk.set("/media", [video("/media/m.mkv"), video("/media/tv/e.mkv")]);
  h.folders.addFolder("/media/tv");
  h.folders.addFolder("/media");
  await h.service.scanFolders(["/media", "/media/tv"]);
  assert.equal(h.find("/media/m.mkv").folder, "/media");
  assert.equal(h.find("/media/tv/e.mkv").folder, "/media/tv");
  assert.equal(h.library.readLocalLibrary().length, 2);
  assert.equal(h.folders.addFolder("/media/tv/show").added, false);
});

test("a relocated folder keeps ids and corrections, and picks up new files", async () => {
  const h = await scanned();
  const before = h.find("/movies/a.mkv");
  h.library.updateLocalEntry(before.id, { title: "Mine", matchLocked: true });
  h.disk.delete("/movies");
  await h.service.scanFolders(["/movies"]);
  h.disk.set("/films", [video("/films/a.mkv"), video("/films/b.mkv"), video("/films/c.mkv")]);
  const plan = await h.relocate.planRelocation(h.folders.readFolders()[0], "/films");
  assert.deepEqual([plan.pairs.length, plan.unmatched], [2, 0]);
  assert.deepEqual(h.paths(), ["/movies/a.mkv", "/movies/b.mkv"], "planning changes nothing");
  await h.relocate.applyRelocation(plan);
  assert.deepEqual(h.paths(), ["/films/a.mkv", "/films/b.mkv", "/films/c.mkv"]);
  assert.deepEqual([h.find("/films/a.mkv").id, h.find("/films/a.mkv").title], [before.id, "Mine"]);
  assert.deepEqual(
    h.folders.readFolders().map((f: { path: string }) => f.path),
    ["/films"],
  );
  assert.deepEqual(h.service.readScanState().unavailable, []);
});
