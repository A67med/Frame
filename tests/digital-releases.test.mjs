import assert from "node:assert/strict";
import test from "node:test";
import { loadModule, readSource } from "../scripts/benchmark-discover.mjs";
import * as radar from "../src/lib/radar/radar.ts";
import * as dates from "../src/lib/radar/release-dates.ts";

const range = { from: "2024-04-01", to: "2024-04-30" };
const records = (...rows) => ({
  results: rows.map(([country, type, day, note]) => ({
    iso_3166_1: country,
    release_dates: [{ type, release_date: day, note }],
  })),
});
const movie = { id: 1, title: "Independent movie" };
const movieMeta = (m) => ({ id: "tmdb:movie:" + m.id, name: m.title, type: "movie" });
function provider(get) {
  return loadModule(readSource("src/lib/radar/digital-releases.ts"), {
    "@/lib/providers/tmdb/tmdb-client": { get },
    "@/lib/providers/tmdb/tmdb-meta-mappers": { movieMeta },
    "./release-dates": dates,
    "./radar": radar,
  });
}
const collect = () => {
  const items = [];
  let failures = 0;
  return {
    items,
    get failures() {
      return failures;
    },
    signal: new AbortController().signal,
    add: (rows) => items.push(...rows),
    failed: () => failures++,
  };
};
test("earliest global type 4 is selected before the browsing window; release evidence survives deduplication", () => {
  const { movieEvents } = provider();
  const data = records(
    ["US", 4, "2024-04-12"],
    ["JP", 4, "2024-04-03"],
    ["FR", 4, "2024-04-03"],
    ["US", 3, "2024-02-01"],
    ["DE", 5, "2024-02-03"],
  );
  const [e] = movieEvents(movie, data, true, range);
  assert.equal(e.day, "2024-04-03");
  assert.deepEqual(
    e.evidence.map((e) => e.country),
    ["JP", "FR"],
  );
  assert.deepEqual(movieEvents(movie, data, true, { from: "2024-04-10", to: range.to }), []);
  const theatre = movieEvents(
    movie,
    records(
      ["FR", 1, "2024-04-05", "Film Festival"],
      ["JP", 2, "2024-04-06"],
      ["CA", 3, "2024-04-07"],
      ["US", 6, "2024-04-08"],
    ),
    false,
    range,
  );
  assert.deepEqual(
    theatre.map((e) => e.kind),
    ["Festival premiere", "Limited theatrical", "Theatrical"],
  );
});
test("worldwide discovery paginates independently of Following and preserves successes on detail failure", async () => {
  const params = [];
  let details = 0;
  const { movieReleases } = provider(async (k, path, p) => {
    if (path === "discover/movie") {
      params.push(p);
      return {
        page: Number(p.page),
        total_pages: 2,
        results: p.page === "1" ? [movie] : [movie, { ...movie, id: 2 }],
      };
    }
    details++;
    return path.includes("/2/") ? null : records(["JP", 4, "2024-04-03"]);
  });
  const sink = collect();
  await movieReleases("test", true, range, sink);
  assert.equal(params.length, 2);
  assert.equal(details, 2);
  assert.equal(sink.failures, 1);
  assert.equal(sink.items.length, 1);
  for (const p of params) {
    assert.equal(p.with_release_type, "4");
    for (const forbidden of ["region", "with_people", "vote_count.gte", "vote_average.gte"])
      assert.ok(!(forbidden in p));
  }
});
test("a saturated discovery range splits into disjoint windows even when total_pages is capped", async () => {
  const sink = collect(),
    scanned = [];
  await radar.visitWindow(
    range,
    async (r, n) => {
      if (r.from === range.from && r.to === range.to)
        return { results: [], page: 1, total_pages: 500, total_results: 12000 };
      scanned.push([r.from, r.to, n]);
      return { page: n, results: [n], total_pages: 2 };
    },
    sink,
    async (rows) => sink.add(rows),
  );
  assert.deepEqual(scanned, [
    ["2024-04-01", "2024-04-15", 1],
    ["2024-04-01", "2024-04-15", 2],
    ["2024-04-16", "2024-04-30", 1],
    ["2024-04-16", "2024-04-30", 2],
  ]);
  assert.equal(sink.failures, 0);
});
test("a single saturated day is explicitly partial; pages after a failed page are retained", async () => {
  const sink = collect();
  await radar.visitWindow(
    { from: range.from, to: range.from },
    async (_, n) => (n === 3 ? null : { page: n, total_pages: 501, results: [n] }),
    sink,
    async (rows) => sink.add(rows),
  );
  assert.equal(sink.failures, 2);
  assert.equal(sink.items.at(-1), 500);
  assert.equal(sink.items.length, 499);
});
