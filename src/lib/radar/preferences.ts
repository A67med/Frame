import type { Feed, RadarEvent } from "./radar";
import { addDays, isDateOnly } from "./release-dates";

export type Preferences = {
  mode: "Timeline" | "Poster grid" | "Calendar";
  sort: string;
  from: string;
  to: string;
  media: string;
  period: "day" | "week";
  genre: string;
  language: string;
  rating: string;
  person: string;
  kind: string;
  production: string;
  confidence: string;
};
export function defaults(feed: Feed): Preferences {
  return {
    mode: feed === "Trending" ? "Poster grid" : "Timeline",
    sort: "Default",
    from: "",
    to: "",
    media: "all",
    period: "day",
    genre: "",
    language: "",
    rating: "",
    person: "",
    kind: "",
    production: "",
    confidence: "",
  };
}

const storageKey = (profile: string, feed: Feed) =>
  "frame.radar.preferences.v1/" + profile + "/" + feed;
export function readPreferences(profile: string, feed: Feed): Preferences {
  const initial = defaults(feed);
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(profile, feed)) ?? "{}");
    const prefs = Object.fromEntries(
      Object.entries(initial).map(([k, v]) => [k, typeof saved?.[k] === "string" ? saved[k] : v]),
    ) as Preferences;
    for (const field of ["from", "to"] as const) if (!isDateOnly(prefs[field])) prefs[field] = "";
    if (prefs.from && prefs.to && prefs.from > prefs.to) {
      prefs.from = "";
      prefs.to = "";
    }
    if (!["Timeline", "Poster grid", "Calendar"].includes(prefs.mode)) prefs.mode = initial.mode;
    if (prefs.period !== "week") prefs.period = "day";
    return prefs;
  } catch {
    return initial;
  }
}
export function savePreferences(profile: string, feed: Feed, prefs: Preferences) {
  try {
    localStorage.setItem(storageKey(profile, feed), JSON.stringify(prefs));
  } catch {
    /* Read-only storage */
  }
}

export function releaseRange(p: Preferences, today: string) {
  return {
    from: p.from || (p.to && p.to < today ? addDays(p.to, -6) : addDays(today, -3)),
    to: p.to || (p.from ? addDays(p.from, 6) : addDays(today, 3)),
  };
}

export function selectEvents(items: RadarEvent[], p: Preferences) {
  const rows = items.filter(
    (e) =>
      (p.media === "all" || p.media === e.meta.type) &&
      (!p.genre || e.meta.genres?.includes(p.genre)) &&
      (!p.language || e.meta.originalLanguage === p.language) &&
      (!p.rating || Number(e.meta.imdbRating) >= Number(p.rating)) &&
      (!p.person || e.people?.some((person) => String(person.id) === p.person)) &&
      (!p.kind || e.kind === p.kind) &&
      (!p.production || (e.production ?? "Unknown") === p.production) &&
      (!p.confidence || e.confidence === p.confidence) &&
      (!p.from || (!!e.day && e.day >= p.from)) &&
      (!p.to || (!!e.day && e.day <= p.to)),
  );
  if (p.sort === "Rating")
    rows.sort((a, b) => Number(b.meta.imdbRating ?? -1) - Number(a.meta.imdbRating ?? -1));
  else if (p.sort === "Popularity")
    rows.sort((a, b) => (b.popularity ?? -1) - (a.popularity ?? -1));
  else if (p.sort === "Newest first" || p.sort === "Oldest first")
    rows.sort((a, b) =>
      !a.day
        ? Number(!!b.day)
        : !b.day
          ? -1
          : p.sort === "Newest first"
            ? b.day.localeCompare(a.day)
            : a.day.localeCompare(b.day),
    );
  return rows;
}
