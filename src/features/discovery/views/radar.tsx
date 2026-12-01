import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useScrollMemory } from "@/app/navigation/use-scroll-memory";
import { useView } from "@/app/navigation/view";
import { BackToTop } from "@/components/back-to-top";
import { useFollows } from "@/lib/follows";
import { activeProfileId } from "@/lib/active-profile-id";
import { useT, useUiLanguage } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import {
  defaults,
  readPreferences,
  releaseRange,
  savePreferences,
  selectEvents,
  type Preferences,
} from "@/lib/radar/preferences";
import { addDays, localIsoDay } from "@/lib/radar/release-dates";
import type { Feed, RadarEvent } from "@/lib/radar/radar";
import { mergeSchedules } from "@/lib/radar/television";
import { EventRow, Results } from "./radar-results";
import { useRadarFeed, type Query } from "./use-radar-feed";
import "./radar.css";

const feeds: Feed[] = [
  "Following",
  "Digital Releases",
  "Theatrical Releases",
  "TV Releases",
  "Trending",
];
type Tab = "Overview" | Feed;
type Common = Pick<Query, "key" | "people" | "translate">;

function SyncStatus({ sync }: { sync: ReturnType<typeof useRadarFeed> }) {
  const t = useT();
  const locale = useUiLanguage();
  const data = sync.data;
  const message = !sync.online
    ? data
      ? t("Offline. Showing saved records.")
      : t("Offline. No saved records for this scope.")
    : sync.loading
      ? data?.updated
        ? t("Refreshing cached results…")
        : t("Synchronizing…")
      : data?.failures
        ? data.stale
          ? t("Refresh incomplete. Previously retrieved records are included.")
          : data.items.length
            ? t("Partial results. Some source requests failed.")
            : t("Release data unavailable.")
        : "";
  return (
    <div className="radar-sync">
      <span role="status">
        {message}
        {data?.updated
          ? " " +
            t("Last successful update: {time}", {
              time: new Date(data.updated).toLocaleString(locale, {
                timeZone: "Africa/Cairo",
                dateStyle: "short",
                timeStyle: "short",
              }),
            })
          : ""}
      </span>
      <button
        title={t("Refresh")}
        aria-label={t("Refresh")}
        disabled={sync.loading || !sync.online}
        onClick={sync.refresh}
      >
        <RefreshCw size={15} />
      </button>
    </div>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
  all = false,
}: {
  label: string;
  value: string;
  options: Array<string | [string, string]>;
  onChange: (s: string) => void;
  all?: boolean;
}) {
  const t = useT();
  return (
    <label>
      {t(label)}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {all && <option value="">{t("All")}</option>}
        {options.map((option) => {
          const [id, name] = typeof option === "string" ? [option, option] : option;
          return (
            <option key={id} value={id}>
              {t(name)}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function Filters({
  feed,
  p,
  change,
  items,
  people,
}: {
  feed: Feed;
  p: Preferences;
  change: (k: keyof Preferences, v: string) => void;
  items: RadarEvent[];
  people: Query["people"];
}) {
  const t = useT();
  const option = (k: keyof Preferences, label: string, values: (string | undefined)[]) => {
    const options = [...new Set([...values, p[k]].filter((x): x is string => !!x))].sort();
    return (
      <Choice label={label} value={p[k]} options={options} all onChange={(v) => change(k, v)} />
    );
  };
  return (
    <div className="radar-fields">
      {(feed === "Following" || feed === "Trending") && (
        <Choice
          label="Media type"
          value={p.media}
          options={[
            ["all", "All titles"],
            ["movie", "Movies"],
            ["series", "TV shows"],
          ]}
          onChange={(v) => change("media", v)}
        />
      )}
      {feed === "Following" && (
        <Choice
          label="Followed person"
          value={p.person}
          options={people.map((p) => [String(p.id), p.name])}
          all
          onChange={(v) => change("person", v)}
        />
      )}
      {option(
        "genre",
        "Genre",
        items.flatMap((e) => e.meta.genres ?? []),
      )}
      {option(
        "language",
        "Language",
        items.map((e) => e.meta.originalLanguage),
      )}
      <Choice
        label="Minimum rating"
        value={p.rating}
        options={Array.from({ length: 10 }, (_, i) => String(i + 1))}
        all
        onChange={(v) => change("rating", v)}
      />
      {feed !== "Trending" && (
        <>
          {option(
            "kind",
            "Release type",
            items.map((e) => e.kind),
          )}
          {option(
            "confidence",
            "Date certainty",
            items.map((e) => e.confidence),
          )}
          {(feed === "Following" || feed === "TV Releases") &&
            option(
              "production",
              "Production status",
              items.map((e) => e.production ?? "Unknown"),
            )}
        </>
      )}
      <Choice
        label="Sort by"
        value={p.sort}
        options={[
          "Default",
          ...(feed === "Trending" ? [] : ["Oldest first", "Newest first"]),
          "Rating",
          ...(feed === "TV Releases" ? [] : ["Popularity"]),
        ]}
        onChange={(v) => change("sort", v)}
      />
      {feed === "Following" && (
        <>
          <label>
            {t("From")}
            <input
              type="date"
              value={p.from}
              max={p.to || undefined}
              onChange={(e) => change("from", e.target.value)}
            />
          </label>
          <label>
            {t("Through")}
            <input
              type="date"
              value={p.to}
              min={p.from || undefined}
              onChange={(e) => change("to", e.target.value)}
            />
          </label>
        </>
      )}
    </div>
  );
}

function Section({ feed, common, today }: { feed: Feed; common: Common; today: string }) {
  const t = useT();
  const { setView } = useView();
  const profile = activeProfileId();
  const [p, setPrefs] = useState(() => readPreferences(profile, feed));
  const [filters, setFilters] = useState(false);
  const [page, setPage] = useState(1);
  const update = (next: Preferences) => {
    setPage(1);
    savePreferences(profile, feed, next);
    setPrefs(next);
  };
  const change = (k: keyof Preferences, v: string) => update({ ...p, [k]: v });
  const range = releaseRange(p, today);
  const calendar = feed !== "Following" && feed !== "Trending";
  const rankedPage =
    feed === "Trending" && !p.genre && !p.language && !p.rating && p.sort === "Default"
      ? page
      : undefined;
  const sync = useRadarFeed({
    ...common,
    ...range,
    feed,
    media: p.media,
    period: p.period,
    page: rankedPage,
  });
  const items = useMemo(
    () =>
      feed === "TV Releases" ? mergeSchedules(sync.data?.items ?? []) : (sync.data?.items ?? []),
    [feed, sync.data?.items],
  );
  const selected = useMemo(() => selectEvents(items, p), [items, p]);
  const initial = defaults(feed);
  const count = (Object.keys(p) as Array<keyof Preferences>).filter(
    (k) => k !== "mode" && k !== "period" && initial[k] !== p[k],
  ).length;
  const move = (step: number) => {
    const days = Math.max(1, 1 + (Date.parse(range.to) - Date.parse(range.from)) / 86400000) * step;
    update({ ...p, from: addDays(range.from, days), to: addDays(range.to, days) });
  };
  return (
    <section className="radar-section">
      <header className="radar-head">
        <div>
          <h2>{t(feed)}</h2>
          <p>
            {feed === "Digital Releases"
              ? t("Earliest recorded digital release worldwide.")
              : feed === "Theatrical Releases"
                ? t("Premieres, limited runs and theatrical openings worldwide.")
                : feed === "TV Releases"
                  ? t("Series, seasons and episodes from TMDB and TVmaze.")
                  : feed === "Following"
                    ? t("The past twelve months and upcoming work from people you follow.")
                    : t("Movies and television in TMDB ranking order.")}
          </p>
        </div>
        {feed === "Following" && (
          <button className="radar-link" onClick={() => setView("following")}>
            {t("Manage Following")} ↗
          </button>
        )}
      </header>
      <div className="radar-tools">
        {calendar && (
          <div className="radar-range">
            <button aria-label={t("Previous period")} onClick={() => move(-1)}>
              ‹
            </button>
            <label>
              {t("From")}
              <input
                type="date"
                value={range.from}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v) update({ ...p, from: v, to: v > range.to ? addDays(v, 6) : range.to });
                }}
              />
            </label>
            <label>
              {t("Through")}
              <input
                type="date"
                value={range.to}
                min={range.from}
                onChange={(e) => {
                  if (e.target.value >= range.from) change("to", e.target.value);
                }}
              />
            </label>
            <button aria-label={t("Next period")} onClick={() => move(1)}>
              ›
            </button>
          </div>
        )}
        {feed === "Trending" ? (
          <div className="radar-switch">
            {(["day", "week"] as const).map((period) => (
              <button
                key={period}
                aria-pressed={p.period === period}
                onClick={() => change("period", period)}
              >
                {period === "day" ? t("Trending Today") : t("Trending This Week")}
              </button>
            ))}
          </div>
        ) : (
          <div className="radar-switch" aria-label={t("Display mode")}>
            {["Timeline", "Poster grid", "Calendar"].map((mode) => (
              <button
                key={mode}
                aria-pressed={p.mode === mode}
                onClick={() => change("mode", mode)}
              >
                {t(mode)}
              </button>
            ))}
          </div>
        )}
        <button
          className="radar-action"
          aria-expanded={filters}
          onClick={() => setFilters(!filters)}
        >
          <SlidersHorizontal size={15} />
          {t("Filters")}
          {count > 0 && " (" + count + ")"}
        </button>
        {count > 0 && (
          <button
            className="radar-link"
            onClick={() => update({ ...initial, mode: p.mode, period: p.period })}
          >
            {t("Clear filters")}
          </button>
        )}
      </div>
      {filters && (
        <Filters feed={feed} p={p} change={change} items={items} people={common.people} />
      )}
      <div className="radar-meta">
        <span>{t("{n} results", { n: selected.length })}</span>
        {rankedPage && (sync.data?.pages ?? 0) > 1 && (
          <div className="radar-switch">
            <button
              aria-label={t("Previous page")}
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              ‹
            </button>
            <span>
              {page} / {sync.data?.pages}
            </span>
            <button
              aria-label={t("Next page")}
              disabled={page >= (sync.data?.pages ?? 1)}
              onClick={() => setPage(page + 1)}
            >
              ›
            </button>
          </div>
        )}
        <SyncStatus sync={sync} />
      </div>
      {selected.length > 0 ? (
        <Results key={JSON.stringify(p)} feed={feed} items={selected} prefs={p} />
      ) : (
        sync.online &&
        !sync.loading &&
        !sync.data?.failures && (
          <p className="radar-empty">
            {feed === "Following" && !common.people.length
              ? t("Follow people to see their projects here.")
              : t("No matching records in this scope.")}
          </p>
        )
      )}
    </section>
  );
}

function Digest({
  feed,
  period = "day",
  common,
  today,
  open,
}: {
  feed: Feed;
  period?: "day" | "week";
  common: Common;
  today: string;
  open: (f: Feed, period?: "day" | "week") => void;
}) {
  const t = useT();
  const sync = useRadarFeed({
    ...common,
    feed,
    from: addDays(today, -3),
    to: addDays(today, 3),
    page: 1,
    media: "all",
    period,
  });
  const rows = useMemo(
    () =>
      feed === "TV Releases" ? mergeSchedules(sync.data?.items ?? []) : (sync.data?.items ?? []),
    [sync.data?.items, feed],
  );
  const past = rows
    .filter((e) => e.day && e.day <= today)
    .sort((a, b) => b.day!.localeCompare(a.day!));
  const future = rows
    .filter((e) => !e.day || e.day > today)
    .sort((a, b) => (a.day ?? "9999").localeCompare(b.day ?? "9999"));
  const lead = feed === "Digital Releases" ? (past[0] ?? future[0]) : undefined;
  const groups: [string, RadarEvent[]][] =
    feed === "Following" || feed === "Digital Releases"
      ? [
          ["Recently released", past],
          ["Upcoming", future],
        ]
      : [["", feed === "Trending" ? rows : [...past, ...future]]];
  return (
    <section className="radar-digest">
      <button
        className="radar-digest-heading"
        onClick={() => open(feed, feed === "Trending" ? period : undefined)}
      >
        <h2>
          {feed === "Trending"
            ? period === "day"
              ? t("Trending Today")
              : t("Trending This Week")
            : t(feed)}
        </h2>
        <ArrowUpRight size={18} />
      </button>
      {lead?.meta.background && (
        <img className="radar-lead-art" src={lead.meta.background} alt="" loading="lazy" />
      )}
      {groups.map(([label, list]) => (
        <div key={label}>
          {label && <h3>{t(label)}</h3>}
          {list.slice(0, label ? 2 : 3).map((e) => (
            <EventRow key={e.key} event={e} brief />
          ))}
          {!list.length && sync.online && !sync.loading && !sync.data?.failures && (
            <small>{t("No matching records in this scope.")}</small>
          )}
        </div>
      ))}
      <SyncStatus sync={sync} />
    </section>
  );
}

export function RadarView({ active = true }: { active?: boolean }) {
  const t = useT();
  const { settings } = useSettings();
  const { openSettings } = useView();
  const { people } = useFollows();
  const [tab, setTab] = useState<Tab>("Overview");
  const [today, setToday] = useState(() => localIsoDay());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setToday(localIsoDay()), 60000);
    return () => clearInterval(timer);
  }, [active]);
  const scrollRef = useRef<HTMLElement>(null);
  useScrollMemory("radar", scrollRef, active);
  const common = { key: settings.tmdbKey, people, translate: settings.translateTitles };
  const open = (f: Feed, period?: "day" | "week") => {
    if (period) {
      const profile = activeProfileId();
      savePreferences(profile, f, { ...readPreferences(profile, f), period });
    }
    setTab(f);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  return (
    <main
      ref={scrollRef}
      data-frame-page="radar"
      className="radar-page relative h-full overflow-y-auto overflow-x-hidden bg-canvas"
    >
      <div className="radar-body">
        <header className="frame-section-heading radar-mast">
          <h1>{t("Radar")}</h1>
          <span>
            {t("Worldwide")} · {t("Cairo time")}
          </span>
        </header>
        <nav className="frame-radar-index" aria-label={t("Radar")}>
          {(["Overview", ...feeds] as Tab[]).map((id) => (
            <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {t(id)}
            </button>
          ))}
        </nav>
        {!common.key && (
          <p className="radar-key">
            {t("Connect TMDB for movie releases, filmographies and trending titles.")}{" "}
            <button onClick={() => openSettings("library")}>{t("Add TMDB key")}</button>
          </p>
        )}
        {active &&
          (tab === "Overview" ? (
            <div className="radar-overview">
              {feeds
                .filter((f) => !!common.key || f === "TV Releases")
                .map((feed) => (
                  <Digest key={feed} feed={feed} common={common} today={today} open={open} />
                ))}
              {common.key && (
                <Digest feed="Trending" period="week" common={common} today={today} open={open} />
              )}
            </div>
          ) : (
            (common.key || tab === "TV Releases") && (
              <Section key={activeProfileId() + tab} feed={tab} common={common} today={today} />
            )
          ))}
        <footer>
          {t("Coverage depends on published source records. Future dates may change.")}
        </footer>
      </div>
      <BackToTop scrollRef={scrollRef} />
    </main>
  );
}
