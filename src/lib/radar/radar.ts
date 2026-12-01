import type { Meta } from "@/lib/cinemeta";
import type { FollowAttribution } from "@/lib/follow-credits";
import { get } from "@/lib/providers/tmdb/tmdb-client";
import {
  movieMeta,
  seriesMeta,
  type RawMovie,
  type RawSeries,
} from "@/lib/providers/tmdb/tmdb-meta-mappers";
import { addDays, isDateOnly, localIsoDay } from "./release-dates";

export type Feed =
  | "Following"
  | "Digital Releases"
  | "Theatrical Releases"
  | "TV Releases"
  | "Trending";
export type Window = { from: string; to: string };
export type Evidence = {
  source: "TMDB" | "TVmaze";
  url: string;
  day?: string;
  country?: string;
  note?: string;
  localDay?: string;
};
export type RadarEvent = {
  key: string;
  meta: Meta;
  kind: string;
  day?: string;
  evidence: Evidence[];
  confidence?: "Confirmed" | "Tentative" | "TBA" | "Conflicting";
  production?: string;
  people?: FollowAttribution[];
  popularity?: number;
  aliases?: string[];
  season?: number;
  episode?: number;
  episodeName?: string;
};

export type Collector = {
  signal: AbortSignal;
  refresh?: boolean;
  pageCount?: (count: number) => void;
  add: (items: RadarEvent[]) => void;
  failed: () => void;
};

export function inWindow(day: string | undefined, range: Window): day is string {
  return !!day && day >= range.from && day <= range.to;
}

export function confidence(day?: string): RadarEvent["confidence"] {
  return !day ? "TBA" : day > localIsoDay() ? "Tentative" : "Confirmed";
}

export async function each<T>(rows: T[], sink: Collector, visit: (row: T) => Promise<void>) {
  let index = 0;
  async function work() {
    while (index < rows.length) {
      sink.signal.throwIfAborted();
      const row = rows[index++];
      try {
        await visit(row);
      } catch {
        sink.signal.throwIfAborted();
        sink.failed();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, work));
}

export type Page<T> = { results: T[]; total_pages: number; total_results?: number; page: number };
type FetchPage<T> = (range: Window, page: number) => Promise<Page<T> | null>;
export async function visitWindow<T>(
  range: Window,
  fetchPage: FetchPage<T>,
  sink: Collector,
  visit: (rows: T[]) => Promise<void>,
) {
  if (!isDateOnly(range.from) || !isDateOnly(range.to) || range.from > range.to)
    throw Error("Invalid release window");
  async function page(r: Window, n: number) {
    sink.signal.throwIfAborted();
    const p = await fetchPage(r, n);
    if (
      !p ||
      !Array.isArray(p.results) ||
      !Number.isSafeInteger(p.total_pages) ||
      p.total_pages < 0 ||
      p.page !== n
    )
      throw Error("Invalid provider page");
    return p;
  }
  async function scan(r: Window) {
    let first;
    try {
      first = await page(r, 1);
    } catch {
      sink.signal.throwIfAborted();
      sink.failed();
      return;
    }
    const saturated = first.total_pages > 500 || (first.total_results ?? 0) > 10000;
    if (saturated && r.from < r.to) {
      const middle = new Date((Date.parse(r.from) + Date.parse(r.to)) / 2)
        .toISOString()
        .slice(0, 10);
      await scan({ from: r.from, to: middle });
      await scan({ from: addDays(middle, 1), to: r.to });
      return;
    }
    if (saturated) sink.failed();
    await visit(first.results);
    for (let n = 2; n <= Math.min(first.total_pages, 500); n++) {
      try {
        const next = await page(r, n);
        await visit(next.results);
      } catch {
        sink.signal.throwIfAborted();
        sink.failed();
      }
    }
  }
  for (let from: string = range.from; from <= range.to; from = addDays(from, 31)) {
    const to = addDays(from, 30);
    await scan({ from, to: to < range.to ? to : range.to });
  }
}

export async function trending(
  key: string,
  period: "day" | "week",
  media: string,
  sink: Collector,
  requestedPage?: number,
) {
  const path = "trending/" + (media === "series" ? "tv" : media) + "/" + period;
  let pages = requestedPage ?? 1;
  const seen = new Set<string>();
  for (let n = requestedPage ?? 1; n <= pages; n++) {
    sink.signal.throwIfAborted();
    const p = await get<Page<RawMovie & RawSeries & { media_type?: string; popularity?: number }>>(
      key,
      path,
      { page: String(n) },
      sink.refresh,
    );
    if (!Array.isArray(p?.results) || p.page !== n || !Number.isInteger(p.total_pages)) {
      sink.failed();
      continue;
    }
    const available = Math.min(p.total_pages, 500);
    sink.pageCount?.(available);
    pages = requestedPage ?? available;
    if ((p.total_pages > 500 || (p.total_results ?? 0) > 10000) && n === (requestedPage ?? 1))
      sink.failed();
    const items: RadarEvent[] = [];
    for (const raw of p.results) {
      const type = raw.media_type ?? media;
      if (type === "person") continue;
      const meta = type === "movie" ? movieMeta(raw) : seriesMeta(raw);
      if (seen.has(meta.id)) continue;
      seen.add(meta.id);
      items.push({
        key: meta.id,
        meta,
        kind: type === "movie" ? "Movie" : "TV show",
        popularity: raw.popularity,
        evidence: [
          {
            source: "TMDB",
            url: "https://www.themoviedb.org/" + (type === "movie" ? "movie" : "tv") + "/" + raw.id,
          },
        ],
      });
    }
    sink.add(items);
  }
}
