const ROOTS = ["movie", "tvshow", "episodedetails"] as const;

export type NfoIds = { tmdbId: number | null; imdbId: string | null };

/**
 * Media managers often append a link after the closing tag, put several
 * episodes in one file, or leave a bare "&" in a title. Each of those makes the
 * whole file invalid XML, so only the first record is kept and bare
 * ampersands are escaped.
 */
export function cleanNfoXml(text: string): string {
  const source = text.replace(/^\uFEFF/, "");
  let first: { name: string; at: number } | null = null;
  for (const name of ROOTS) {
    const at = source.search(new RegExp(`<${name}[\\s>]`, "i"));
    if (at >= 0 && (first == null || at < first.at)) first = { name, at };
  }
  if (!first) return source;
  const closing = new RegExp(`</${first.name}\\s*>`, "i").exec(source.slice(first.at));
  if (!closing) return source;
  const record = source.slice(first.at, first.at + closing.index + closing[0].length);
  return record.replace(/&(?!(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);)/gi, "&amp;");
}

/** Ids from the links an .nfo carries, including files that are only a link. */
export function idsFromNfoLinks(text: string): NfoIds {
  const tmdb = /themoviedb\.org\/(?:movie|tv)\/(\d+)/i.exec(text);
  const imdb = /imdb\.com\/title\/(tt\d+)/i.exec(text);
  return { tmdbId: tmdb ? Number(tmdb[1]) : null, imdbId: imdb ? imdb[1] : null };
}

/** .nfo files are UTF-8 unless a byte order mark says UTF-16. */
export function decodeNfo(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding).decode(bytes);
}
