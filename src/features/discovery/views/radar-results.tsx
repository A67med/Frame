import { useState } from "react";
import { useView } from "@/app/navigation/view";
import { useT, useUiLanguage } from "@/lib/i18n";
import { openExternalUrlStrict } from "@/lib/window";
import type { RadarEvent, Feed } from "@/lib/radar/radar";
import type { Preferences } from "@/lib/radar/preferences";

export function dateText(day: string, locale: string, compact = false) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: compact ? "short" : "long",
    day: "numeric",
    ...(compact ? {} : { year: "numeric" }),
  }).format(new Date(day + "T12:00:00Z"));
}

export function EventRow({
  event: e,
  poster = false,
  brief = false,
}: {
  event: RadarEvent;
  poster?: boolean;
  brief?: boolean;
}) {
  const t = useT();
  const locale = useUiLanguage();
  const { openMeta } = useView();
  const [details, setDetails] = useState(false);
  const name = e.meta.name;
  const providers = [...new Set(e.evidence.map((r) => r.source))].join(" + ");
  return (
    <article className={poster ? "radar-poster" : "radar-entry"}>
      <button
        className="radar-title"
        onClick={() =>
          e.meta.id.startsWith("tvmaze:")
            ? void openExternalUrlStrict(e.evidence[0].url)
            : openMeta(e.meta)
        }
      >
        {e.meta.poster ? (
          <img alt="" src={e.meta.poster} loading="lazy" />
        ) : (
          <span className="radar-art-placeholder" aria-hidden="true">
            {name.slice(0, 1)}
          </span>
        )}
        <span className="min-w-0">
          <strong>{name}</strong>
          {e.season !== undefined && (
            <small>
              {t("Season {n}", { n: e.season })}
              {e.episode !== undefined && " · " + t("Episode {n}", { n: e.episode })}
              {e.episodeName && " · " + e.episodeName}
            </small>
          )}
          <small>
            {[
              e.day && dateText(e.day, locale, true),
              t(e.kind),
              e.confidence && e.confidence !== "Confirmed" && t(e.confidence),
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
          {!!e.people?.length && (
            <small>{e.people.map((p) => p.name + " (" + t(p.role) + ")").join(", ")}</small>
          )}
        </span>
      </button>
      {!brief && (
        <div className="radar-provenance">
          <button type="button" aria-expanded={details} onClick={() => setDetails(!details)}>
            {providers}
          </button>
          {details && (
            <div className="radar-evidence">
              {(e.production || e.people) && (
                <p>
                  {t("Production status")} · {t(e.production ?? "Unknown")}
                </p>
              )}
              {e.confidence && <p>{t(e.confidence)}</p>}
              {e.evidence.map((r, i) => (
                <button key={i} onClick={() => void openExternalUrlStrict(r.url)}>
                  {[r.source, r.day, r.country, r.note].filter(Boolean).join(" · ")} ↗
                </button>
              ))}
              {e.evidence.some((r) => r.source === "TVmaze") && (
                <button
                  onClick={() =>
                    void openExternalUrlStrict("https://creativecommons.org/licenses/by-sa/4.0/")
                  }
                >
                  TVmaze · CC BY-SA
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function Calendar({ rows }: { rows: RadarEvent[] }) {
  const t = useT();
  const locale = useUiLanguage();
  const months = new Map<string, Map<number, RadarEvent[]>>();
  for (const e of rows) {
    const month = e.day?.slice(0, 7) ?? "";
    const days = months.get(month) ?? new Map<number, RadarEvent[]>();
    months.set(month, days);
    const d = Number(e.day?.slice(8) ?? 0);
    const list = days.get(d) ?? [];
    list.push(e);
    days.set(d, list);
  }
  return (
    <div className="radar-calendars">
      {[...months]
        .sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)))
        .map(([month, days]) => {
          if (!month)
            return (
              <section key="tba">
                <h3>{t("Announced / TBA")}</h3>
                {days.get(0)?.map((e) => (
                  <EventRow key={e.key} event={e} />
                ))}
              </section>
            );
          const start = new Date(month + "-01T12:00:00Z");
          const count = new Date(
            Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
          ).getUTCDate();
          return (
            <section key={month}>
              <h3>
                {start.toLocaleDateString(locale, {
                  timeZone: "UTC",
                  month: "long",
                  year: "numeric",
                })}
              </h3>
              <div className="radar-calendar">
                {Array.from({ length: 7 }, (_, i) => (
                  <b key={"w" + i}>
                    {new Date(Date.UTC(2024, 0, 7 + i)).toLocaleDateString(locale, {
                      weekday: "short",
                      timeZone: "UTC",
                    })}
                  </b>
                ))}
                {Array.from({ length: count }, (_, i) => (
                  <div
                    className="radar-cell"
                    key={i}
                    style={i === 0 ? { gridColumnStart: start.getUTCDay() + 1 } : undefined}
                  >
                    <time>{i + 1}</time>
                    {days.get(i + 1)?.map((e) => (
                      <EventRow key={e.key} event={e} />
                    ))}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
    </div>
  );
}

export function Results({
  items,
  prefs,
  feed,
}: {
  items: RadarEvent[];
  prefs: Preferences;
  feed: Feed;
}) {
  const t = useT();
  const locale = useUiLanguage();
  const [limit, setLimit] = useState(84);
  const grouped = new Map<string, RadarEvent[]>();
  const ordered = [...items];
  if (prefs.sort === "Default" && feed !== "Trending")
    ordered.sort((a, b) =>
      a.kind === "Recently released" && b.kind === "Recently released"
        ? (b.day ?? "").localeCompare(a.day ?? "")
        : (a.day ?? "9999").localeCompare(b.day ?? "9999"),
    );
  if (feed === "Following" && prefs.mode !== "Calendar") {
    for (const kind of ["Recently released", "Upcoming", "In production", "Announced / TBA"])
      grouped.set(kind, []);
    for (const e of ordered) grouped.get(e.kind)?.push(e);
  } else grouped.set("", ordered);
  return (
    <div className="radar-results">
      {[...grouped].map(([kind, group]) => {
        // Reserve an initial page for every Following group, including undated work.
        const rows = group.slice(0, limit);
        if (!rows.length) return null;
        const timeline = new Map<string, RadarEvent[]>();
        for (const e of rows) {
          const day = e.day ?? "";
          const list = timeline.get(day) ?? [];
          list.push(e);
          timeline.set(day, list);
        }
        return (
          <section key={kind}>
            {kind && (
              <h3>
                {t(kind)} <small>{group.length}</small>
              </h3>
            )}
            {prefs.mode === "Calendar" ? (
              <Calendar rows={rows} />
            ) : prefs.mode === "Poster grid" ? (
              <div className="radar-grid">
                {rows.map((e) => (
                  <EventRow key={e.key} event={e} poster />
                ))}
              </div>
            ) : (
              [...timeline].map(([day, list]) => (
                <div className="radar-day" key={day}>
                  <h4>{day ? dateText(day, locale) : t("TBA")}</h4>
                  <div>
                    {list.map((e) => (
                      <EventRow key={e.key} event={e} />
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>
        );
      })}
      {[...grouped.values()].some((g) => g.length > limit) && (
        <button className="radar-action" onClick={() => setLimit((n) => n + 84)}>
          {t("Show more")}
        </button>
      )}
    </div>
  );
}
