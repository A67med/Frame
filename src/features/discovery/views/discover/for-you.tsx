import { useEffect, useMemo, useState } from "react";
import { FollowedPeopleChip } from "@/components/followed-people-chip";

import { PickCard } from "@/components/pick-card";
import { Row } from "@/components/row";
import { Spinner } from "@/components/spinner";
import { useAuth } from "@/lib/auth";
import type { Meta } from "@/lib/cinemeta";
import { getVoteEntries } from "@/lib/feed/preferences";
import type { FollowAttribution } from "@/lib/follow-credits";
import { useFollowCredits } from "@/lib/follow-credits";
import { useFollows } from "@/lib/follows";
import { useT } from "@/lib/i18n";
import { fetchForYou, type ForYouResult, type TasteInput } from "@/lib/radar/for-you";

import { localIsoDay } from "@/lib/radar/release-dates";
import { movieWatchedIds } from "@/lib/movie-watched";
import { watchedFlagIds } from "@/lib/watched-flag";
import { useMyRatings } from "@/lib/ratings/store";
import { useSettings } from "@/lib/settings";
import { library } from "@/lib/stremio";
import { useView } from "@/app/navigation/view";
import { readLocalEntries, subscribeWatchlist } from "@/features/watchlist/watchlist";

/** A poster card with an optional followed-people chip under it. */
const RadarCard = Object.assign(
  function RadarCard({
    meta,
    reason,
    people = [],
  }: {
    meta: Meta;
    reason?: string;
    people?: FollowAttribution[];
  }) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <PickCard meta={meta} reason={reason} />
        <FollowedPeopleChip people={people} />
      </div>
    );
  },
  { isPosterCard: true as const },
);

function RowMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-40 items-center gap-3 text-[13px] text-ink-subtle">{children}</div>
  );
}

function RetryMessage({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <RowMessage>
      {t("TMDB didn't answer.")}
      <button type="button" onClick={onRetry} className="text-accent hover:underline">
        {t("Try again")}
      </button>
    </RowMessage>
  );
}

function useTasteInput(authKey: string | null): TasteInput {
  const ratings = useMyRatings();
  // readLocalEntries builds a new array on each call, so it can't be a store snapshot.
  const [watchlist, setWatchlist] = useState(readLocalEntries);
  useEffect(() => subscribeWatchlist(() => setWatchlist(readLocalEntries())), []);
  const [watched, setWatched] = useState<TasteInput["watched"]>([]);
  useEffect(() => {
    if (!authKey) {
      setWatched([]);
      return;
    }
    let cancelled = false;
    setWatched([]);
    library(authKey)
      .then((items) => {
        if (cancelled) return;
        setWatched(
          items
            .filter((i) => !i.removed && !i.temp && (i.state?.timeWatched ?? 0) > 0)
            .sort((a, b) => (b.state?.lastWatched ?? "").localeCompare(a.state?.lastWatched ?? ""))
            .map((i) => ({ id: i._id, type: i.type, name: i.name })),
        );
      })
      // Viewing history is one signal among several, so For You still works without it.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authKey]);
  return useMemo(() => {
    const localMovies = Array.from(movieWatchedIds(), (id) => ({ id, type: "movie" }));
    const flags = Array.from(watchedFlagIds(), (id) => ({
      id,
      type: id.startsWith("tmdb:tv:") ? "series" : id.startsWith("tmdb:movie:") ? "movie" : "",
    }));
    return {
      ratings,
      watchlist,
      watched: [...watched, ...localMovies, ...flags],
      votes: getVoteEntries(),
    };
  }, [ratings, watchlist, watched]);
}

export function ForYouSection({ tmdbKey, title }: { tmdbKey: string; title?: string }) {
  const t = useT();
  const { settings } = useSettings();
  const { authKey } = useAuth();
  const { people } = useFollows();
  const { credits, loading: creditsLoading } = useFollowCredits(tmdbKey, people);
  const { setView } = useView();
  const taste = useTasteInput(authKey);
  const genres = settings.customCalendar.genres;
  const [result, setResult] = useState<ForYouResult | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (creditsLoading) return;
    let cancelled = false;
    setResult(null);
    fetchForYou(tmdbKey, { taste, follows: credits, genres, today: localIsoDay(Date.now()) })
      .then((next) => {
        if (!cancelled) setResult(next);
      })
      .catch(() => {
        if (!cancelled) setResult({ items: [], hasSignals: true, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [tmdbKey, taste, credits, genres, creditsLoading, attempt]);

  let body: React.ReactNode;
  if (!result) {
    body = (
      <RowMessage>
        <Spinner />
      </RowMessage>
    );
  } else if (result.failed) {
    body = <RetryMessage onRetry={() => setAttempt((n) => n + 1)} />;
  } else if (result.items.length === 0) {
    body = (
      <RowMessage>
        <div className="grid gap-3">
          <p>
            {result.hasSignals
              ? t("Nothing new to recommend right now.")
              : t("Follow people, rate titles or add to your watchlist to get recommendations.")}
          </p>
          <button
            type="button"
            className="justify-self-start rounded-full bg-accent px-4 py-2 text-canvas"
            onClick={() => setView("following")}
          >
            {t("Manage Following")}
          </button>
        </div>
      </RowMessage>
    );
  } else {
    return (
      <Row title={title ?? t("For You")} min={148} shape="portrait" scrollKey="discover:for-you">
        {result.items.map((item) => (
          <RadarCard
            key={item.meta.id}
            meta={item.meta}
            people={item.people}
            reason={
              item.becauseOf
                ? t("Because of {title}", { title: item.becauseOf })
                : item.matchesGenres
                  ? t("Matches your genres")
                  : undefined
            }
          />
        ))}
      </Row>
    );
  }
  return (
    <section className="grid gap-5">
      <h2 className="text-2xl font-semibold">{title ?? t("For You")}</h2>
      {body}
    </section>
  );
}
