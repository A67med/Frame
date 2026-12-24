import "./_indexeddb-stub.ts";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import { existsSync, readdirSync, readFileSync } from "node:fs";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";

// Synthetic values only.
const TOKEN = "synthetic-stremboxd-token";
const SESSION = JSON.stringify({ userToken: TOKEN, userId: "u1", username: "someone", loginAt: 1 });
const OLD_SETTINGS = {
  region: "EG",
  tmdbKey: "synthetic-tmdb",
  letterboxd: {
    enabled: true,
    mode: "full",
    username: "someone",
    encodedConfig: "synthetic-config",
    selectedCatalogs: ["letterboxd-watchlist"],
  },
};

const local = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => local.get(k) ?? null,
  setItem: (k: string, v: string) => void local.set(k, String(v)),
  removeItem: (k: string) => void local.delete(k),
  key: (i: number) => [...local.keys()][i] ?? null,
  get length() {
    return local.size;
  },
};
(globalThis as Record<string, unknown>).window = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: unknown) => clearTimeout(id as never),
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { purgeStremboxd } = await import("../src/lib/removed-stremboxd.ts");
const { loadStoredSettings } = await import("../src/lib/settings/load.ts");
const { applyBackup, buildBackup, parseBackup } = await import("../src/lib/backup.ts");

const ROOT = new URL("../", import.meta.url);

test("starting Frame deletes the saved sign-in and every copy of its settings", () => {
  local.clear();
  local.set("harbor.letterboxd.session.v1", SESSION);
  local.set("harbor.letterboxd.session.v1.p_ab_cd", SESSION);
  for (const key of ["harbor.settings", "harbor.settings.shared", "harbor.settings.p_ab_cd"])
    local.set(key, JSON.stringify(OLD_SETTINGS));
  local.set("harbor.resume.tt1", "42");

  purgeStremboxd();

  assert.equal(
    [...local].some(([k, v]) => k.includes("letterboxd") || v.includes("letterboxd")),
    false,
  );
  assert.deepEqual(JSON.parse(local.get("harbor.settings.shared")!), {
    region: "EG",
    tmdbKey: "synthetic-tmdb",
  });
  assert.equal(local.get("harbor.resume.tt1"), "42");
});

test("the purge leaves settings it does not understand exactly as they were", () => {
  local.clear();
  local.set("harbor.settings", '{"letterboxd": broken');
  local.set("harbor.settings.shared", '{ "showLetterboxdBadge": true }');
  purgeStremboxd();
  assert.equal(local.get("harbor.settings"), '{"letterboxd": broken');
  assert.equal(local.get("harbor.settings.shared"), '{ "showLetterboxdBadge": true }');
});

test("old settings load without the integration and keep MDBList scores", () => {
  local.clear();
  local.set(
    "harbor.settings",
    JSON.stringify({ ...OLD_SETTINGS, showLetterboxdBadge: true, showLetterboxdDetail: false }),
  );
  const settings = loadStoredSettings("harbor.settings") as unknown as Record<string, unknown>;
  assert.equal("letterboxd" in settings, false);
  assert.equal(settings.tmdbKey, "synthetic-tmdb");
  assert.equal(settings.showLetterboxdBadge, true);
  assert.equal(settings.showLetterboxdDetail, false);
});

test("restoring an older backup cannot bring the integration back", async () => {
  for (const sections of [undefined, ["sessions", "settings"]]) {
    local.clear();
    const parsed = parseBackup(
      JSON.stringify({
        format: "harbor-backup",
        version: 1,
        app: "0.6.1",
        exportedAt: "2026-12-01T00:00:00.000Z",
        data: {
          "harbor.letterboxd.session.v1": SESSION,
          "harbor.settings": JSON.stringify(OLD_SETTINGS),
          "harbor.settings.shared": JSON.stringify(OLD_SETTINGS),
          "harbor.installed-addons": '["https://example.test/manifest.json"]',
        },
        ...(sections ? { sections } : {}),
      }),
    );
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    await applyBackup(parsed.backup);
    const dump = JSON.stringify([...local]);
    assert.equal(dump.includes(TOKEN), false);
    assert.equal(dump.includes("synthetic-config"), false);
    assert.equal(JSON.parse(local.get("harbor.settings.shared")!).region, "EG");
    assert.equal(local.get("harbor.installed-addons"), '["https://example.test/manifest.json"]');
  }
});

test("a file holding only the retired sign-in has nothing to restore", () => {
  const parsed = parseBackup(
    JSON.stringify({ format: "harbor-backup", data: { "harbor.letterboxd.session.v1": SESSION } }),
  );
  assert.equal(parsed.ok, false);
});

test("a new backup never contains the retired sign-in", async () => {
  local.clear();
  local.set("harbor.letterboxd.session.v1", SESSION);
  local.set("harbor.search.recent.default", "[]");
  const backup = await buildBackup();
  assert.equal(JSON.stringify(backup).includes(TOKEN), false);
});

test("no shipped code signs in to Stremboxd or builds its addon addresses", () => {
  assert.equal(existsSync(new URL("src/lib/stremboxd", ROOT)), false);
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = new URL(e.isDirectory() ? `${e.name}/` : e.name, dir);
      if (e.isDirectory()) {
        if (e.name !== "locales" && e.name !== "assets") walk(p);
      } else if (/\.(?:tsx?|rs|json)$/.test(e.name)) {
        const text = readFileSync(p, "utf8");
        if (/api\.stremboxd\.com|stremboxd\.com\/(?:auth|configure|[^"\s]*manifest)/i.test(text))
          offenders.push(p.pathname);
      }
    }
  };
  walk(new URL("src/", ROOT));
  walk(new URL("src-tauri/src/", ROOT));
  walk(new URL("src-tauri/capabilities/", ROOT));
  assert.deepEqual(offenders, []);
});
