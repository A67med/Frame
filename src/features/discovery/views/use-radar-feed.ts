import { useEffect, useState } from "react";
import type { FollowedPerson } from "@/lib/follows";
import { activeProfileId } from "@/lib/active-profile-id";
import { effectiveTmdbLanguage } from "@/lib/providers/tmdb/tmdb-client";
import { movieReleases } from "@/lib/radar/digital-releases";
import { followingReleases } from "@/lib/radar/following";
import { trending, type Collector, type Feed, type Window } from "@/lib/radar/radar";
import { mazeTelevision, tmdbTelevision } from "@/lib/radar/television";
import { readSnapshot, synchronize, type Snapshot } from "@/lib/radar/sync";
import { localIsoDay } from "@/lib/radar/release-dates";

export type Query = Window & {
  feed: Feed;
  key: string;
  people: FollowedPerson[];
  period: "day" | "week";
  media: string;
  page?: number;
  translate: boolean;
};
export function useRadarFeed(q: Query) {
  const people = q.feed === "Following" ? JSON.stringify(q.people) : "[]";
  const dated = q.feed !== "Following" && q.feed !== "Trending";
  const from = dated ? q.from : "",
    to = dated ? q.to : "";
  const period = q.feed === "Trending" ? q.period : "day",
    media = q.feed === "Trending" ? q.media : "all";
  const page = q.feed === "Trending" ? q.page : undefined;
  const { feed, key } = q;
  const day = localIsoDay();
  const scope = JSON.stringify([
    activeProfileId(),
    effectiveTmdbLanguage(),
    q.translate,
    feed,
    from,
    to,
    period,
    media,
    page,
    feed === "Following" ? day : "",
    JSON.parse(people).map((p: FollowedPerson) => [p.id, p.role]),
    !!key,
  ]);
  const [state, setState] = useState<{ scope: string; data?: Snapshot; loading: boolean }>({
    scope,
    loading: true,
  });
  const [request, setRequest] = useState<{ scope: string; id: number }>();
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, []);
  useEffect(() => {
    let live = true;
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const range = { from, to };
    const ttl =
      feed === "Trending"
        ? 30 * 60000
        : feed === "Following"
          ? 6 * 3600000
          : to < day
            ? 24 * 3600000
            : 3600000;
    const collect = async (sink: Collector) => {
      if (feed === "Following") return followingReleases(key, JSON.parse(people), sink);
      if (feed === "Trending") return trending(key, period, media, sink, page);
      if (feed === "TV Releases") {
        const results = await Promise.allSettled([
          key ? tmdbTelevision(key, range, sink) : Promise.resolve(),
          mazeTelevision(range, sink),
        ]);
        for (const r of results) if (r.status === "rejected") sink.failed();
        return;
      }
      return movieReleases(key, feed === "Digital Releases", range, sink);
    };
    async function refresh(force: boolean) {
      const cached = await readSnapshot(scope);
      if (!live) return;
      if (!online) {
        setState({ scope, data: cached, loading: false });
        return;
      }
      const age = Date.now() - (cached?.attempted ?? 0);
      const interval = cached?.failures ? 5 * 60000 : ttl;
      if (cached && !force && age < interval) {
        setState({ scope, data: cached, loading: false });
        timer = setTimeout(() => void refresh(true), interval - age);
        return;
      }
      setState({ scope, data: cached, loading: true });
      const job = synchronize(
        scope,
        cached,
        (sink) => collect({ ...sink, refresh: force }),
        (items) => {
          if (live)
            setState({
              scope,
              loading: true,
              data: {
                updated: cached?.updated ?? 0,
                attempted: 0,
                failures: 0,
                stale: false,
                items,
              },
            });
        },
      );
      release = job.release;
      try {
        const next = await job.promise;
        if (live) {
          setState({ scope, data: next, loading: false });
          timer = setTimeout(() => void refresh(true), next.failures ? 5 * 60000 : ttl);
        }
      } catch {
        if (live) {
          setState({
            scope,
            data: {
              items: cached?.items ?? [],
              updated: cached?.updated ?? 0,
              attempted: Date.now(),
              failures: 1,
              stale: !!cached,
            },
            loading: false,
          });
          timer = setTimeout(() => void refresh(true), 5 * 60000);
        }
      }
    }
    void refresh(request?.scope === scope);
    return () => {
      live = false;
      clearTimeout(timer);
      release?.();
    };
  }, [scope, key, feed, from, to, period, media, page, people, day, request, online]);
  return {
    online,
    ...(state.scope === scope ? state : { loading: true, data: undefined }),
    refresh: () => setRequest({ scope, id: Date.now() }),
  };
}
