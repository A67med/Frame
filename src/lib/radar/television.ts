import { get } from "@/lib/providers/tmdb/tmdb-client";
import { seriesMeta, type RawSeries } from "@/lib/providers/tmdb/tmdb-meta-mappers";
import { safeFetch } from "@/infrastructure/networking/safe-fetch";
import { createRequestScheduler } from "@/lib/request-scheduler";
import { addDays, isDateOnly, releaseDay } from "./release-dates";
import {
  confidence,
  each,
  inWindow,
  visitWindow,
  type Collector,
  type Page,
  type RadarEvent,
  type Window,
} from "./radar";

function episodeKind(season: number, episode: number | null) {
  if (episode !== 1 || season === 0) return "Episode";
  return season === 1 ? "Series premiere" : "Season premiere";
}

type Episode = { id: number; episode_number: number; name: string; air_date?: string };
type Season = { season_number: number; air_date?: string };
type Series = {
  seasons: Season[];
  status?: string;
  external_ids?: { imdb_id?: string; tvdb_id?: number };
};
function aliases(imdb?: string | null, tvdb?: number | null) {
  return [imdb && /^tt\d+$/.test(imdb) ? imdb : "", tvdb ? "tvdb:" + tvdb : ""].filter(Boolean);
}

async function tmdbEpisodes(key: string, range: Window, sink: Collector) {
  const seen = new Set<number>();
  await visitWindow<RawSeries>(
    range,
    (r, n) =>
      get<Page<RawSeries>>(
        key,
        "discover/tv",
        {
          "air_date.gte": r.from,
          "air_date.lte": r.to,
          include_adult: "true",
          include_null_first_air_dates: "true",
          timezone: "Africa/Cairo",
          page: String(n),
          sort_by: "first_air_date.asc",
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
      await each(fresh, sink, async (row) => {
        const path = "tv/" + row.id;
        const detail = await get<Series>(key, path, { append_to_response: "external_ids" });
        if (!Array.isArray(detail?.seasons)) throw Error("Series details unavailable");
        if (!detail.seasons.length && !inWindow(row.first_air_date, range)) sink.failed();
        const meta = seriesMeta(row);
        const ids = aliases(detail.external_ids?.imdb_id, detail.external_ids?.tvdb_id);
        const url = "https://www.themoviedb.org/" + path;
        const emit = (
          kind: string,
          day: string,
          season: number,
          episode?: number,
          name?: string,
        ) => {
          const target =
            url + "/season/" + season + (episode !== undefined ? "/episode/" + episode : "");
          sink.add([
            {
              key: meta.id + "/" + season + "/" + (episode ?? "premiere"),
              meta,
              day,
              kind,
              season,
              episode,
              episodeName: name,
              aliases: ids,
              production: detail.status,
              evidence: [{ source: "TMDB", url: target, day }],
              confidence: confidence(day),
            },
          ]);
        };
        // TMDB gives seasons a start date but no end date. Seasons can overlap (especially specials).
        // Batch season summaries for shows discovered airing in this window only.
        const seasons = detail.seasons.filter(
          (s) => !isDateOnly(s.air_date) || s.air_date <= range.to,
        );
        for (let i = 0; i < seasons.length; i += 8) {
          sink.signal.throwIfAborted();
          const group = seasons.slice(i, i + 8);
          const data = await get<Record<string, { episodes?: Episode[] }>>(key, path, {
            append_to_response: group.map((s) => "season/" + s.season_number).join(","),
          });
          for (const s of group) {
            const episodes = data?.["season/" + s.season_number]?.episodes;
            if (!Array.isArray(episodes)) sink.failed();
            let premiere = false;
            for (const e of episodes ?? []) {
              if (!inWindow(e.air_date, range)) continue;
              if (e.episode_number === 1) premiere = true;
              emit(
                episodeKind(s.season_number, e.episode_number),
                e.air_date,
                s.season_number,
                e.episode_number,
                e.name,
              );
            }
            if (!premiere && s.season_number > 0 && inWindow(s.air_date, range)) {
              emit(episodeKind(s.season_number, 1), s.air_date, s.season_number);
            }
          }
        }
      });
    },
  );
}

export async function tmdbTelevision(key: string, range: Window, sink: Collector) {
  // A new series may have a first-air date before TMDB has created its season or episode rows.
  const premieres = visitWindow<RawSeries>(
    range,
    (r, n) =>
      get<Page<RawSeries>>(
        key,
        "discover/tv",
        {
          "first_air_date.gte": r.from,
          "first_air_date.lte": r.to,
          sort_by: "first_air_date.asc",
          include_adult: "true",
          timezone: "Africa/Cairo",
          page: String(n),
        },
        sink.refresh,
      ),
    sink,
    async (rows) => {
      for (const row of rows) {
        const day = row.first_air_date;
        if (!inWindow(day, range)) continue;
        const meta = seriesMeta(row);
        sink.add([
          {
            key: meta.id + "/series-premiere",
            meta,
            day,
            kind: "Series premiere",
            confidence: confidence(day),
            evidence: [{ source: "TMDB", url: "https://www.themoviedb.org/tv/" + row.id, day }],
          },
        ]);
      }
    },
  );
  const parts = await Promise.allSettled([premieres, tmdbEpisodes(key, range, sink)]);
  for (const part of parts) if (part.status === "rejected") sink.failed();
}

type MazeShow = {
  id: number;
  name: string;
  genres?: string[];
  language?: string;
  status?: string;
  externals?: { imdb?: string; thetvdb?: number };
  image?: { medium?: string };
};
type MazeEpisode = {
  id: number;
  name: string;
  season: number;
  number: number | null;
  airstamp: string | null;
  airdate: string;
  _embedded?: { show: MazeShow };
};
const mazeRequests = createRequestScheduler({ concurrency: 2 });

export async function mazeTelevision(range: Window, sink: Collector) {
  // Source days are broadcaster-local. Include the neighbouring days, then group by Cairo.
  const end = addDays(range.to, 1);
  for (let day = addDays(range.from, -1); day <= end; day = addDays(day, 1)) {
    sink.signal.throwIfAborted();
    const url = "https://api.tvmaze.com/schedule/web?date=" + day;
    try {
      let rows: MazeEpisode[] | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        sink.signal.throwIfAborted();
        const res = await mazeRequests.schedule(url, async () => {
          const r = await safeFetch(url, { signal: AbortSignal.timeout(25000) });
          if (r.status === 429 || r.status >= 500) {
            mazeRequests.pauseFor(
              Math.max(2000 * 2 ** attempt, (Number(r.headers.get("Retry-After")) || 0) * 1000),
            );
            return null;
          }
          if (!r.ok) throw Error("TVmaze unavailable");
          return (await r.json()) as MazeEpisode[];
        });
        if (res) {
          rows = res;
          break;
        }
      }
      if (!Array.isArray(rows)) throw Error("Invalid TVmaze schedule");
      const events: RadarEvent[] = [];
      for (const row of rows) {
        const date = releaseDay(row.airstamp) ?? releaseDay(row.airdate);
        if (!inWindow(date, range)) continue;
        const show = row._embedded?.show;
        if (!show?.id || !row.id) {
          sink.failed();
          continue;
        }
        const ids = aliases(show.externals?.imdb, show.externals?.thetvdb);
        const meta = {
          id: ids.find((id) => id.startsWith("tt")) ?? "tvmaze:" + show.id,
          type: "series" as const,
          name: show.name,
          poster: show.image?.medium,
          genres: show.genres,
          originalLanguage: show.language,
        };
        events.push({
          key: "tvmaze:episode:" + row.id,
          meta,
          aliases: ids,
          season: row.season,
          episode: row.number ?? undefined,
          episodeName: row.name,
          day: date,
          kind: episodeKind(row.season, row.number),
          production: show.status,
          confidence: confidence(date),
          evidence: [
            {
              source: "TVmaze",
              url: "https://www.tvmaze.com/episodes/" + row.id,
              day: date,
              localDay: row.airdate,
            },
          ],
        });
      }
      sink.add(events);
    } catch {
      sink.signal.throwIfAborted();
      sink.failed();
    }
  }
}

// Only join an episode across providers with a common external show ID and season/episode identity.
// A later local date can be the same broadcast after converting its timestamp to Cairo.
export function mergeSchedules(rows: RadarEvent[]) {
  const byAlias = new Map<string, RadarEvent>();
  const result: RadarEvent[] = [];
  for (const row of rows) {
    const ids =
      row.episode === undefined
        ? []
        : (row.aliases ?? []).map((id) => [id, row.season, row.episode].join("/"));
    const match = ids
      .map((id) => byAlias.get(id))
      .find((other) => {
        if (!other || other.evidence.some((e) => e.source === row.evidence[0].source)) return false;
        // Numbering can differ across editions. Require a matching date or episode title.
        const sameDay =
          other.day === row.day ||
          other.evidence[0].localDay === row.day ||
          row.evidence[0].localDay === other.day;
        return (
          sameDay ||
          (!!row.episodeName && row.episodeName.toLowerCase() === other.episodeName?.toLowerCase())
        );
      });
    if (!match) {
      const copy = { ...row, evidence: [...row.evidence] };
      result.push(copy);
      for (const id of ids) byAlias.set(id, copy);
      continue;
    }
    const maze = row.evidence[0].source === "TVmaze" ? row : match;
    const tmdb = maze === row ? match : row;
    const consistent =
      tmdb.day === maze.day ||
      tmdb.day === maze.evidence.find((e) => e.source === "TVmaze")?.localDay;
    const day = consistent ? maze.day : tmdb.day;
    Object.assign(match, {
      meta: tmdb.meta,
      key: tmdb.key,
      day,
      production: tmdb.production ?? maze.production,
      confidence: consistent ? confidence(day) : "Conflicting",
      evidence: [...match.evidence, ...row.evidence],
    });
  }
  const premieres = new Set(
    result
      .filter((e) => e.season === 1 && e.kind === "Series premiere")
      .flatMap((e) => e.evidence.map((source) => e.meta.id + "/" + source.day)),
  );
  return result.filter(
    (e) => !e.key.endsWith("/series-premiere") || !premieres.has(e.meta.id + "/" + e.day),
  );
}
