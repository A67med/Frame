import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, RotateCcw, X } from "lucide-react";
import { Search } from "@/components/icons/search-icon";
import { get, IMG } from "@/lib/providers/tmdb/tmdb-client";
import { useSettings } from "@/lib/settings";
import { useT } from "@/lib/i18n";
import {
  parseFilename,
  updateLocalEntries,
  type LocalEntry,
} from "@/features/library/local-library";
import { episodeLabel } from "@/features/library/local-library/player-src";
import { matchAgain } from "@/features/library/local-library/scan-service";
import { Dropdown } from "@/components/dropdown";
import { useModalBack } from "@/lib/use-modal-back";

type Candidate = {
  tmdbId: number;
  title: string;
  year: string | null;
  posterPath: string | null;
  poster: string | null;
  overview: string;
};

export type IdentifyResolution = {
  tmdbId: number;
  imdbId: string | null;
  poster: string | null;
  title: string;
  year: number | null;
  type: "movie" | "show";
};

const ALL = "all";

/** Null for an empty field, undefined for something that is not a number. */
function fieldNumber(text: string): number | null | undefined {
  if (!text.trim()) return null;
  return /^\d{1,4}$/.test(text.trim()) ? Number(text) : undefined;
}

/**
 * The season and episode the user typed. One file gets both; several files can
 * only share a season, and keep their own episode numbers.
 */
function episodePatch(
  targets: LocalEntry[],
  season: string,
  episode: string,
): Partial<LocalEntry> | null {
  const s = fieldNumber(season);
  const e = fieldNumber(episode);
  if (s == null || (targets.length === 1 && e == null)) return null;
  if (targets.length > 1)
    return targets.every((t) => t.season === s) ? null : { season: s, episodeLocked: true };
  const [only] = targets;
  if (e == null || (only.season === s && only.episode === e)) return null;
  return { type: "show", season: s, episode: e, episodeEnd: e, episodeLocked: true };
}

const NUMBER_FIELD =
  "h-9 w-[72px] rounded-[10px] border border-edge-soft bg-canvas/50 px-3 text-center text-[13px] tabular-nums text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

async function searchTmdb(key: string, kind: "movie" | "tv", query: string): Promise<Candidate[]> {
  const data = await get<{ results?: any[] }>(key, `search/${kind}`, {
    query,
    include_adult: "false",
  });
  return (data?.results ?? []).slice(0, 20).map((r) => {
    const date: string | undefined = r.release_date ?? r.first_air_date;
    return {
      tmdbId: r.id as number,
      title: (r.title ?? r.name ?? "") as string,
      year: date ? date.slice(0, 4) : null,
      posterPath: (r.poster_path ?? null) as string | null,
      poster: r.poster_path ? `${IMG}/w185${r.poster_path}` : null,
      overview: (r.overview ?? "") as string,
    };
  });
}

async function resolveImdb(key: string, kind: "movie" | "tv", id: number): Promise<string | null> {
  try {
    const ext = await get<{ imdb_id?: string }>(key, `${kind}/${id}/external_ids`);
    return ext?.imdb_id && ext.imdb_id.startsWith("tt") ? ext.imdb_id : null;
  } catch {
    return null;
  }
}

function seedQuery(title: string): string {
  return (
    title
      .replace(/\bs\d{1,2}[\s._-]*e\d{1,3}.*$/i, "")
      .replace(/\b\d{1,2}x\d{1,3}.*$/i, "")
      .replace(/\bseason[\s._-]*\d.*$/i, "")
      .trim() || title
  );
}

export function IdentifyModal({
  target: group,
  onClose,
  onResolved,
}: {
  target: LocalEntry[] | null;
  onClose: () => void;
  /** Takes the choice instead of the local library, for titles kept elsewhere. */
  onResolved?: (ids: string[], resolution: IdentifyResolution) => void;
}) {
  const t = useT();
  const { settings } = useSettings();
  const key = settings.tmdbKey?.trim() || "";
  const [scope, setScope] = useState(ALL);
  const target = useMemo(() => {
    const only = group?.find((entry) => entry.id === scope);
    return only ? [only] : group;
  }, [group, scope]);
  const head = target && target.length ? target[0] : null;
  const [season, setSeason] = useState("");
  const [episode, setEpisode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [kind, setKind] = useState<"movie" | "tv">("movie");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [picking, setPicking] = useState<number | null>(null);

  useEffect(() => {
    if (!head) return;
    const inferred = parseFilename(head.filename);
    setKind(inferred.type === "show" || head.type === "show" ? "tv" : "movie");
    // A file named only "S01E01" says nothing about the show; its folder did.
    const named = inferred.type === "show" && !/^s\d+[\s.]*e\d+$/i.test(inferred.title.trim());
    setQuery(seedQuery(named ? inferred.title : (head.title ?? "")));
    setResults([]);
    setSeason(head.season?.toString() ?? "");
    setEpisode(head.episode?.toString() ?? "");
    setProblem(null);
  }, [head?.id, target?.length]);

  useEffect(() => setScope(ALL), [group]);

  useModalBack(head != null, onClose);

  useEffect(() => {
    if (!head || !key) return;
    const q = query.trim();
    if (!q) {
      setResults([]);
      return;
    }
    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void searchTmdb(key, kind, q)
        .then((r) => {
          if (alive) setResults(r);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [head?.id, key, kind, query]);

  const noKey = useMemo(() => !key, [key]);

  if (!head || !target) return null;

  const pick = async (c: Candidate) => {
    setPicking(c.tmdbId);
    const imdbId = await resolveImdb(key, kind, c.tmdbId);
    const ids = target.map((e) => e.id);
    const resolution: IdentifyResolution = {
      tmdbId: c.tmdbId,
      imdbId,
      poster: c.posterPath ? `${IMG}/w342${c.posterPath}` : null,
      title: c.title || head.title,
      year: c.year ? parseInt(c.year, 10) : head.year,
      type: kind === "tv" ? "show" : "movie",
    };
    if (onResolved) onResolved(ids, resolution);
    else
      updateLocalEntries(ids, {
        ...(kind === "tv" ? episodePatch(target, season, episode) : null),
        ...resolution,
        needsReview: false,
        pendingMatch: undefined,
        matchLocked: true,
      });
    setPicking(null);
    onClose();
  };

  const newEpisode = kind === "tv" ? episodePatch(target, season, episode) : null;
  const saveEpisode = () => {
    if (!newEpisode) return;
    updateLocalEntries(
      target.map((e) => e.id),
      newEpisode,
    );
    onClose();
  };

  const corrected = target.some((entry) => entry.matchLocked || entry.episodeLocked);
  const undoCorrection = async () => {
    setPicking(-1);
    const ok = await matchAgain(target.map((entry) => entry.id)).catch(() => false);
    setPicking(null);
    if (ok) onClose();
    else setProblem(t("TMDB could not be reached, so your correction was kept."));
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("What is this title?")}
      className="pointer-events-auto fixed inset-0 z-[170] flex items-start justify-center overflow-y-auto bg-black/72 py-[8vh] backdrop-blur-md animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex w-full max-w-[560px] flex-col gap-5 rounded-3xl border border-edge-soft bg-elevated/95 px-7 py-7 shadow-[0_30px_80px_-25px_rgba(0,0,0,0.85)] animate-in zoom-in-95 fade-in duration-200">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="text-[18px] font-medium tracking-tight text-ink">
              {t("What is this title?")}
            </h2>
            <p className="truncate text-[12px] text-ink-subtle" title={head.filename}>
              {target.length > 1
                ? t("{n} episodes · {file}", { n: target.length, file: head.filename })
                : head.filename}
            </p>
          </div>
          <button
            autoFocus
            data-tv-initial-focus
            data-tv-modal-close
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-canvas/40 text-ink-subtle transition-colors hover:bg-canvas/60 hover:text-ink"
            aria-label={t("Cancel")}
          >
            <X size={16} />
          </button>
        </div>

        {group && group.length > 1 && (
          <Dropdown
            value={scope}
            onChange={setScope}
            ariaLabel={t("Files to change")}
            options={[
              { value: ALL, label: t("All {n} files", { n: group.length }) },
              ...group.map((entry) => ({
                value: entry.id,
                label: [episodeLabel(entry), entry.filename].filter(Boolean).join(" · "),
              })),
            ]}
          />
        )}

        <div className="flex items-center gap-1.5">
          {(["movie", "tv"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors ${
                kind === k
                  ? "bg-ink text-canvas"
                  : "bg-canvas/50 text-ink-muted ring-1 ring-edge-soft hover:text-ink"
              }`}
            >
              {k === "movie" ? t("Movie") : t("Series")}
            </button>
          ))}
        </div>

        {kind === "tv" && !onResolved && (
          <div className="flex flex-wrap items-center gap-2.5 text-[12.5px] text-ink-muted">
            <label className="flex items-center gap-2">
              {t("Season")}
              <input
                inputMode="numeric"
                value={season}
                onChange={(e) => setSeason(e.target.value)}
                className={NUMBER_FIELD}
              />
            </label>
            {target.length === 1 && (
              <label className="flex items-center gap-2">
                {t("Episode")}
                <input
                  inputMode="numeric"
                  value={episode}
                  onChange={(e) => setEpisode(e.target.value)}
                  className={NUMBER_FIELD}
                />
              </label>
            )}
            {newEpisode && (head.tmdbId != null || head.imdbId) && (
              <button
                type="button"
                onClick={saveEpisode}
                className="h-9 rounded-full bg-ink px-4 text-[12.5px] font-semibold text-canvas transition-colors hover:bg-ink/90"
              >
                {t("Save for {title}", { title: head.title })}
              </button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2.5 rounded-2xl border border-edge-soft bg-canvas/50 px-3.5">
          <Search size={16} className="shrink-0 text-ink-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search TMDB…")}
            className="h-11 w-full bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-subtle"
          />
          {loading && <Loader2 size={15} className="shrink-0 animate-spin text-ink-subtle" />}
        </div>

        {problem && (
          <p
            role="alert"
            className="rounded-xl bg-danger/15 px-3 py-2 text-[12px] text-danger ring-1 ring-danger/30"
          >
            {problem}
          </p>
        )}
        {noKey ? (
          <p className="rounded-xl bg-danger/15 px-3 py-2 text-[12px] text-danger ring-1 ring-danger/30">
            {t("Add a TMDB key in Settings → Library to search.")}
          </p>
        ) : (
          <div className="flex max-h-[42vh] flex-col gap-1 overflow-y-auto">
            {results.length === 0 && !loading && query.trim() && (
              <p className="px-1 py-6 text-center text-[13px] text-ink-muted">
                {t("No matches. Try a different search.")}
              </p>
            )}
            {results.map((c) => (
              <button
                key={c.tmdbId}
                type="button"
                disabled={picking != null}
                onClick={() => void pick(c)}
                className="group flex items-center gap-3.5 rounded-2xl px-2 py-2 text-start transition-colors hover:bg-canvas/60 disabled:opacity-60"
              >
                <div className="h-[72px] w-[48px] shrink-0 overflow-hidden rounded-lg bg-canvas ring-1 ring-edge-soft">
                  {c.poster ? (
                    <img
                      src={c.poster}
                      alt=""
                      className="h-full w-full object-cover"
                      loading="lazy"
                    />
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-[13.5px] font-semibold text-ink">
                    <span className="truncate">{c.title}</span>
                    {c.year && (
                      <span className="shrink-0 text-[12px] font-normal text-ink-subtle">
                        {c.year}
                      </span>
                    )}
                    {picking === c.tmdbId && (
                      <Loader2 size={13} className="shrink-0 animate-spin text-ink-subtle" />
                    )}
                  </span>
                  {c.overview && (
                    <span className="line-clamp-2 text-[11.5px] leading-snug text-ink-muted">
                      {c.overview}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}

        {corrected && (
          <button
            type="button"
            disabled={picking != null}
            onClick={() => void undoCorrection()}
            className="flex items-center gap-2 self-start text-[12.5px] font-semibold text-ink-muted transition-colors hover:text-ink disabled:opacity-60"
          >
            <RotateCcw size={13} strokeWidth={2.2} />
            {t("Undo my correction and match automatically")}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
