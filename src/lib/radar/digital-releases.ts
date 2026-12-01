import { get } from "@/lib/providers/tmdb/tmdb-client";
import { movieMeta, type RawMovie } from "@/lib/providers/tmdb/tmdb-meta-mappers";
import { releaseDay } from "./release-dates";
import {
  confidence,
  each,
  inWindow,
  visitWindow,
  type Collector,
  type Evidence,
  type Page,
  type RadarEvent,
  type Window,
} from "./radar";

type Movie = RawMovie & { popularity?: number };
type Dates = {
  results: {
    iso_3166_1: string;
    release_dates: { type: number; release_date: string; note?: string }[];
  }[];
};
const labels: Record<number, string> = {
  1: "Premiere",
  2: "Limited theatrical",
  3: "Theatrical",
  4: "Digital release",
};

export function movieEvents(
  movie: Movie,
  data: Dates,
  digital: boolean,
  range: Window,
  incomplete?: () => void,
): RadarEvent[] {
  const url = "https://www.themoviedb.org/movie/" + movie.id + "/releases";
  const records: Array<Evidence & { type: number }> = [];
  for (const group of data.results) {
    if (!Array.isArray(group?.release_dates)) {
      incomplete?.();
      continue;
    }
    for (const row of group.release_dates) {
      if (digital ? row.type !== 4 : ![1, 2, 3].includes(row.type)) continue;
      const day = releaseDay(row.release_date, true);
      if (!day) {
        incomplete?.();
        continue;
      }
      records.push({
        source: "TMDB",
        url,
        day,
        country: group.iso_3166_1,
        note: row.note,
        type: row.type,
      });
    }
  }
  records.sort((a, b) => a.day!.localeCompare(b.day!));
  const meta = movieMeta(movie);
  const events = new Map<string, RadarEvent>();
  for (const record of records) {
    const day = record.day!;
    if (digital && day !== records[0].day) break;
    if (!inWindow(day, range)) continue;
    const kind =
      record.type === 1 && /festival/i.test(record.note ?? "")
        ? "Festival premiere"
        : labels[record.type];
    const key = digital ? meta.id : [meta.id, kind, day].join("/");
    const existing = events.get(key);
    if (existing) {
      if (!existing.evidence.some((e) => e.country === record.country && e.note === record.note))
        existing.evidence.push(record);
    } else
      events.set(key, {
        key,
        meta,
        kind,
        day,
        evidence: [record],
        popularity: movie.popularity,
        confidence: confidence(day),
      });
  }
  return [...events.values()];
}

export async function movieReleases(key: string, digital: boolean, range: Window, sink: Collector) {
  const seen = new Set<number>();
  await visitWindow<Movie>(
    range,
    (r, n) =>
      get<Page<Movie>>(
        key,
        "discover/movie",
        {
          "release_date.gte": r.from,
          "release_date.lte": r.to,
          with_release_type: digital ? "4" : "1|2|3",
          include_adult: "true",
          include_video: "true",
          sort_by: "primary_release_date.asc",
          page: String(n),
        },
        sink.refresh,
      ),
    sink,
    async (rows) => {
      const fresh = rows.filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      });
      await each(fresh, sink, async (movie) => {
        if (!Number.isSafeInteger(movie.id) || !movie.title) throw Error("Invalid movie");
        const data = await get<Dates>(
          key,
          "movie/" + movie.id + "/release_dates",
          {},
          sink.refresh,
        );
        if (!data || !Array.isArray(data.results)) throw Error("Missing release records");
        sink.add(movieEvents(movie, data, digital, range, sink.failed));
      });
    },
  );
}
