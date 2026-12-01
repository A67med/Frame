import assert from "node:assert/strict";
import test from "node:test";
import "./_localstorage-stub.ts";
import "./_indexeddb-stub.ts";
import {
  defaults,
  readPreferences,
  savePreferences,
  selectEvents,
} from "../src/lib/radar/preferences.ts";
import { readSnapshot, synchronize } from "../src/lib/radar/sync.ts";
import { mergeSchedules } from "../src/lib/radar/television.ts";
import * as dates from "../src/lib/radar/release-dates.ts";
import * as radar from "../src/lib/radar/radar.ts";
import { mergeFollowCredits } from "../src/lib/follow-credits.ts";
import { loadModule, readSource } from "../scripts/benchmark-discover.mjs";
const event = {
  key: "tmdb:tv:1/2/3",
  meta: { id: "tmdb:tv:1", type: "series", name: "A" },
  day: "2024-04-01",
  kind: "Episode",
  episodeName: "The Letter",
  season: 2,
  episode: 3,
  aliases: ["tt123"],
  evidence: [{ source: "TMDB", day: "2024-04-01" }],
};
const maze = {
  ...event,
  key: "tvmaze:episode:2",
  day: "2024-04-02",
  evidence: [{ source: "TVmaze", day: "2024-04-02", localDay: "2024-04-01" }],
};
test("independent schedules retain provenance and distinguish a timezone difference from incompatible dates", () => {
  for (const input of [
    [event, maze],
    [maze, event],
  ]) {
    const [joined] = mergeSchedules(input);
    assert.equal(joined.key, event.key);
    assert.equal(joined.day, maze.day);
    assert.equal(joined.evidence.length, 2);
    assert.notEqual(joined.confidence, "Conflicting");
  }
  assert.equal(
    mergeSchedules([
      event,
      { ...maze, evidence: [{ source: "TVmaze", localDay: "2024-04-02" }] },
    ])[0].confidence,
    "Conflicting",
  );
  assert.equal(mergeSchedules([event, { ...maze, aliases: ["tt456"] }]).length, 2);
  assert.equal(radar.confidence("2099-04-02"), "Tentative");
  assert.equal(radar.confidence(), "TBA");
});
test("persistent cache is shared across subscribers and a failed refresh keeps the last successful records", async () => {
  let runs = 0;
  const fetch = async (sink) => {
    runs++;
    sink.add([event]);
  };
  const a = synchronize("unit-cache", undefined, fetch, () => {});
  const b = synchronize("unit-cache", undefined, fetch, () => {});
  a.release();
  const first = await b.promise;
  b.release();
  assert.equal(runs, 1);
  const disk = await readSnapshot("unit-cache");
  assert.deepEqual(disk, first);
  const retry = synchronize(
    "unit-cache",
    disk,
    async (sink) => {
      sink.failed();
      sink.add([maze]);
    },
    () => {},
  );
  const partial = await retry.promise;
  retry.release();
  assert.equal(partial.stale, true);
  assert.equal(partial.failures, 1);
  assert.equal(partial.updated, disk.updated);
  assert.equal(partial.items.length, 2);
  assert.deepEqual((await readSnapshot("unit-cache")).items, partial.items);
  const clean = synchronize(
    "unit-cache",
    partial,
    async () => {},
    () => {},
  );
  assert.deepEqual((await clean.promise).items, []);
  clean.release();
});
test("display, filters and sorting are isolated across tabs and profiles", () => {
  const pref = { ...defaults("Following"), mode: "Calendar", sort: "Rating", person: "42" };
  savePreferences("one", "Following", pref);
  assert.deepEqual(readPreferences("one", "Following"), pref);
  assert.equal(readPreferences("two", "Following").mode, "Timeline");
  assert.equal(readPreferences("one", "Trending").mode, "Poster grid");
  assert.equal(selectEvents([event], defaults("TV Releases")).length, 1);
  assert.equal(selectEvents([event], { ...pref, person: "", rating: "7" }).length, 0);
});
test("following includes all roles and people, undated work, distant releases and the exact leap-year cutoff across partial responses", async () => {
  const people = Array.from({ length: 11 }, (_, i) => ({
    id: i + 1,
    role: "any",
    name: "Person " + i,
  }));
  const credit = (id, date) => ({
    id,
    mediaType: "movie",
    title: "Title " + id,
    releaseDate: date,
    popularity: 0,
    voteCount: 0,
    voteAverage: 0,
  });
  const { followingReleases } = loadModule(readSource("src/lib/radar/following.ts"), {
    "@/lib/follow-credits": { mergeFollowCredits },
    "@/lib/feed/tags": { MOVIE_GENRES: {}, TV_GENRES: {} },
    "@/lib/providers/tmdb/tmdb-people": {
      tmdbPerson: async (_, id) =>
        id === 4
          ? null
          : {
              cast: [
                credit(1, "2023-03-01"),
                credit(2, "2090-01-01"),
                credit(3),
                credit(4, "2023-02-28"),
              ],
              crew: [{ ...credit(5), job: "Writer" }],
            },
    },
    "@/lib/providers/tmdb/tmdb-client": {
      get: async (_, path) => ({ status: path.endsWith("/3") ? "In Production" : "Planned" }),
    },
    "./release-dates": dates,
    "./radar": radar,
  });
  const rows = new Map();
  let failures = 0;
  await followingReleases(
    "test",
    people,
    {
      signal: new AbortController().signal,
      add: (items) => items.forEach((e) => rows.set(e.key, e)),
      failed: () => failures++,
    },
    "2024-03-01",
  );
  assert.equal(failures, 1);
  assert.equal(rows.size, 4);
  assert.equal(rows.get("tmdb:movie:1").people.length, 10);
  assert.equal(rows.get("tmdb:movie:2").kind, "Upcoming");
  assert.equal(rows.get("tmdb:movie:3").kind, "In production");
  assert.equal(rows.get("tmdb:movie:5").kind, "Announced / TBA");
});
test("TMDB calendar uses season and episode air dates for shows first broadcast years earlier", async () => {
  const { tmdbTelevision } = loadModule(readSource("src/lib/radar/television.ts"), {
    "@/lib/providers/tmdb/tmdb-client": {
      get: async (_, path, p) => {
        if (path === "discover/tv") {
          if (p["first_air_date.gte"])
            return {
              page: 1,
              total_pages: 1,
              results: [{ id: 2, name: "New", first_air_date: "2024-04-03" }],
            };
          assert.equal(p["air_date.gte"], "2024-04-01");
          return {
            page: 1,
            total_pages: 1,
            results: [{ id: 1, first_air_date: "2010-01-01", name: "Show" }],
          };
        }
        if (p.append_to_response === "external_ids")
          return {
            seasons: [{ season_number: 3, air_date: "2024-04-04" }],
            external_ids: { imdb_id: "tt123" },
            status: "Returning Series",
          };
        return {
          "season/3": {
            episodes: [
              { episode_number: 1, name: "Open", air_date: "2024-04-04" },
              { episode_number: 2, name: "Next", air_date: "2024-04-06" },
              { episode_number: 3, air_date: null },
            ],
          },
        };
      },
    },
    "@/lib/providers/tmdb/tmdb-meta-mappers": {
      seriesMeta: (s) => ({ ...event.meta, name: s.name }),
    },
    "./release-dates": dates,
    "./radar": radar,
    "@/infrastructure/networking/safe-fetch": {},
    "@/lib/request-scheduler": { createRequestScheduler: () => ({}) },
  });
  const result = [];
  await tmdbTelevision(
    "key",
    { from: "2024-04-01", to: "2024-04-07" },
    {
      signal: new AbortController().signal,
      add: (items) => result.push(...items),
      failed: () => assert.fail(),
    },
  );
  assert.deepEqual(result.map((e) => [e.day, e.kind]).sort(), [
    ["2024-04-03", "Series premiere"],
    ["2024-04-04", "Season premiere"],
    ["2024-04-06", "Episode"],
  ]);
});
test("discover owns recommendations and Radar exposes only release and ranking feeds", () => {
  const view = readSource("src/features/discovery/views/radar.tsx");
  assert.doesNotMatch(view, /watchlist|ForYou|fetchTrendingPopular/i);
  assert.match(readSource("src/features/discovery/views/discover.tsx"), /<ForYouSection/);
  assert.match(
    readSource("src/features/discovery/views/discover/for-you.tsx"),
    /fetchForYou\(tmdbKey/,
  );
});

test("trending requests the chosen ranked page and preserves TMDB order in combined and media-specific feeds", async () => {
  const requests = [];
  const client = loadModule(readSource("src/lib/radar/radar.ts"), {
    "@/lib/providers/tmdb/tmdb-client": {
      get: async (_, path, params) => {
        requests.push([path, params.page]);
        return {
          page: Number(params.page),
          total_pages: 10,
          results: [
            { id: 7, name: "Series", media_type: "tv" },
            { id: 2, name: "Director", media_type: "person" },
            { id: 7, title: "Movie", media_type: "movie" },
          ],
        };
      },
    },
    "@/lib/providers/tmdb/tmdb-meta-mappers": {
      movieMeta: (r) => ({ id: "movie:" + r.id }),
      seriesMeta: (r) => ({ id: "series:" + r.id }),
    },
    "./release-dates": dates,
  });
  let pages = 0;
  const rows = [];
  const sink = {
    signal: new AbortController().signal,
    pageCount: (n) => {
      pages = n;
    },
    add: (items) => rows.push(...items),
    failed: () => assert.fail(),
  };
  await client.trending("test", "week", "all", sink, 2);
  assert.deepEqual(
    rows.map((r) => r.key),
    ["series:7", "movie:7"],
  );
  assert.equal(pages, 10);
  await client.trending("test", "day", "series", sink, 1);
  assert.deepEqual(requests, [
    ["trending/all/week", "2"],
    ["trending/tv/day", "1"],
  ]);
});

test("abandoning a calendar cannot overwrite the replacement synchronization", async () => {
  let finish;
  const pending = new Promise((r) => {
    finish = r;
  });
  const old = synchronize(
    "unit-race",
    undefined,
    async (sink) => {
      await pending;
      sink.add([maze]);
    },
    () => {},
  );
  old.release();
  const replacement = synchronize(
    "unit-race",
    undefined,
    async (sink) => sink.add([event]),
    () => {},
  );
  await replacement.promise;
  replacement.release();
  finish();
  await assert.rejects(old.promise, { name: "AbortError" });
  assert.deepEqual((await readSnapshot("unit-race")).items, [event]);
});
