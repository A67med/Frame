import type { LocalEntry } from "@/features/library/local-library";
import type { PlayerSrc } from "@/app/navigation/view";
import { isKnownLanguage, normalizeLang } from "@/features/subtitles/language";
import { episodeSpanLabel, parseEpisodeSpan } from "@/lib/episode-span";

export function episodeLabel(e: LocalEntry): string | null {
  if (e.type === "show" && e.season != null && e.episode != null) {
    return episodeSpanLabel({
      season: e.season,
      episode: e.episode,
      episodeEnd: e.episodeEnd ?? parseEpisodeSpan(e.filename)?.episodeEnd,
    });
  }
  return null;
}

/** Words that describe a subtitle rather than its language. */
const SUBTITLE_MARKS = new Set(["sdh", "cc", "forced", "full", "default", "sub", "subs"]);

function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const extensionAt = name.lastIndexOf(".");
  return extensionAt > 0 ? name.slice(0, extensionAt) : name;
}

/**
 * The language a sidecar's name states: "Movie.en.srt", "Movie.eng.forced.srt",
 * "Movie [Arabic].srt" or, in a Subs folder, "2_English.srt". A name of its own
 * is only trusted when it is nothing but a language.
 */
export function subtitleLanguage(videoPath: string, subtitlePath: string): string | undefined {
  const videoStem = fileStem(videoPath).toLowerCase();
  const subtitleStem = fileStem(subtitlePath).toLowerCase();
  const rest = subtitleStem.startsWith(videoStem) ? subtitleStem.slice(videoStem.length) : null;
  const named = rest != null && /^($|[^\p{L}\p{N}])/u.test(rest);
  const words = (named ? rest : subtitleStem)
    .split(/[.\s_()[\]]+/)
    .filter((word) => word && !/^\d+$/.test(word) && !SUBTITLE_MARKS.has(word));
  const phrase = words.join(" ");
  if (isKnownLanguage(phrase)) return normalizeLang(phrase);
  const word = named ? words[0]?.replace(/^-+/, "") : undefined;
  // "in" is Indonesian in old codes; normalizeLang handles it.
  return isKnownLanguage(word) ? normalizeLang(word) : undefined;
}

export function localPlayerSrc(
  entry: LocalEntry,
  isAnimeHint?: boolean,
  selectedEpisode?: { season: number; episode: number },
): PlayerSrc {
  const epLabel = episodeLabel(entry);
  const inferred = parseEpisodeSpan(entry.filename);
  const episodeSpan =
    entry.season != null && entry.episode != null
      ? {
          season: entry.season,
          episode: entry.episode,
          episodeEnd: entry.episodeEnd ?? inferred?.episodeEnd ?? entry.episode,
        }
      : undefined;
  return {
    meta: {
      id: entry.imdbId ?? `local:${entry.id}`,
      type: entry.type === "show" ? "series" : "movie",
      name: entry.title,
      poster: entry.poster ?? undefined,
      releaseInfo: entry.year ? String(entry.year) : undefined,
    },
    imdbId: entry.imdbId ?? undefined,
    episode: epLabel
      ? {
          season: selectedEpisode?.season ?? (entry.season as number),
          episode: selectedEpisode?.episode ?? (entry.episode as number),
          imdbId: entry.imdbId ?? undefined,
        }
      : undefined,
    episodeEnd: episodeSpan?.episodeEnd,
    episodeSpan,
    url: entry.path,
    title: entry.title,
    subtitle: ["Local", epLabel ?? (entry.year ? String(entry.year) : entry.filename)]
      .filter(Boolean)
      .join(" · "),
    notWebReady: true,
    isAnime: isAnimeHint || entry.isAnime,
    subtitles: entry.subtitlePaths?.map((url) => ({
      url,
      lang: subtitleLanguage(entry.path, url),
      trustedSource: true,
    })),
    streamRef: { resolvedFilename: entry.filename },
  };
}
