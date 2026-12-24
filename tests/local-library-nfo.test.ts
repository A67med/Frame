import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanNfoXml,
  decodeNfo,
  idsFromNfoLinks,
} from "../src/features/library/local-library/nfo-text.ts";

test("a link after the closing tag does not spoil the record", () => {
  const nfo = `\uFEFF<?xml version="1.0"?>\n<movie><title>Film</title></movie>\nhttps://www.themoviedb.org/movie/603-the-matrix`;
  assert.equal(cleanNfoXml(nfo), "<movie><title>Film</title></movie>");
  assert.deepEqual(idsFromNfoLinks(nfo), { tmdbId: 603, imdbId: null });
});

test("only the first of several episodes in one file is read", () => {
  const nfo =
    "<episodedetails><episode>1</episode></episodedetails>\n<episodedetails><episode>2</episode></episodedetails>";
  assert.equal(cleanNfoXml(nfo), "<episodedetails><episode>1</episode></episodedetails>");
});

test("bare ampersands are escaped and real entities kept", () => {
  assert.equal(
    cleanNfoXml("<movie><title>Fast & Furious &amp; &#38; &#x26;</title></movie>"),
    "<movie><title>Fast &amp; Furious &amp; &#38; &#x26;</title></movie>",
  );
});

test("a file that is only a link still names the title", () => {
  assert.deepEqual(idsFromNfoLinks("https://www.imdb.com/title/tt0133093/"), {
    tmdbId: null,
    imdbId: "tt0133093",
  });
  assert.equal(cleanNfoXml("https://www.imdb.com/title/tt0133093/").startsWith("https"), true);
});

test("UTF-16 files are decoded by their byte order mark", () => {
  const utf16 = new Uint8Array([0xff, 0xfe, ...Buffer.from("<movie/>", "utf16le")]);
  assert.equal(decodeNfo(utf16), "<movie/>");
  assert.equal(decodeNfo(new TextEncoder().encode("<movie>é</movie>")), "<movie>é</movie>");
});
