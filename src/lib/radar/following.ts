import { mergeFollowCredits } from "@/lib/follow-credits";
import type { FollowedPerson } from "@/lib/follows";
import { MOVIE_GENRES, TV_GENRES } from "@/lib/feed/tags";
import { tmdbPerson, type PersonDetail } from "@/lib/providers/tmdb/tmdb-people";
import { get } from "@/lib/providers/tmdb/tmdb-client";
import { localIsoDay, yearAgo } from "./release-dates";
import { confidence, each, type Collector, type RadarEvent } from "./radar";

export async function followingReleases(
  key: string,
  people: FollowedPerson[],
  sink: Collector,
  today = localIsoDay(),
) {
  const entries: Array<{ person: FollowedPerson; detail: PersonDetail }> = [];
  await each(people, sink, async (person) => {
    const detail = await tmdbPerson(key, person.id, true);
    if (!detail) throw Error("Filmography unavailable");
    if (detail.incompleteCredits) sink.failed();
    entries.push({ person, detail });
  });
  const earliest = yearAgo(today);
  const events: RadarEvent[] = [];
  for (const credit of mergeFollowCredits(entries)) {
    const day = credit.releaseDate ?? undefined;
    if (day && day < earliest) continue;
    const genres = credit.mediaType === "movie" ? MOVIE_GENRES : TV_GENRES;
    events.push({
      key: credit.id,
      meta: {
        ...credit.meta,
        genres: Object.keys(genres).filter((g) => credit.genreIds.includes(genres[g])),
      },
      day,
      kind: !day ? "Announced / TBA" : day > today ? "Upcoming" : "Recently released",
      people: credit.people,
      popularity: credit.popularity,
      confidence: confidence(day),
      evidence: [
        {
          source: "TMDB",
          url: "https://www.themoviedb.org/" + credit.mediaType + "/" + credit.tmdbId,
          day,
        },
      ],
    });
  }
  sink.add(events);
  await each(
    events.filter((e) => !e.day || e.day > today),
    sink,
    async (event) => {
      const [, media, id] = event.meta.id.split(":");
      const detail = await get<{ status?: string }>(key, media + "/" + id);
      if (!detail) throw Error("Production status unavailable");
      if (!detail.status) return;
      const kind =
        !event.day && ["In Production", "Post Production", "Pilot"].includes(detail.status)
          ? "In production"
          : event.kind;
      sink.add([{ ...event, kind, production: detail.status }]);
    },
  );
}
