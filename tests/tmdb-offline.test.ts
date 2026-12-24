import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createRequestScheduler } from "../src/lib/request-scheduler.ts";
import { createCatalogCache, isCatalogPath } from "../src/lib/providers/tmdb/tmdb-catalog-cache.ts";
import { isKeptOffline, offlineKey } from "../src/lib/providers/tmdb/tmdb-offline-cache.ts";

function client(respond: () => Promise<Response>, online = { onLine: true }) {
  const source = ts.transpileModule(readFileSync("src/lib/providers/tmdb/tmdb-client.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const answers = new Map<string, unknown>();
  const calls: string[] = [];
  const modules: Record<string, unknown> = {
    "@/infrastructure/networking/safe-fetch": {
      safeFetch: async (url: string) => {
        calls.push(url);
        return respond();
      },
    },
    "@/lib/request-scheduler": { createRequestScheduler },
    "./tmdb-catalog-cache": { createCatalogCache, isCatalogPath },
    "./tmdb-offline-cache": {
      isKeptOffline,
      rememberAnswer: async (url: string, data: unknown) => void answers.set(offlineKey(url), data),
      recallAnswer: async (url: string) => answers.get(offlineKey(url)) ?? null,
    },
  };
  const api: any = {};
  new Function("require", "exports", "navigator", "console", source)(
    (name: string) => modules[name],
    api,
    online,
    { ...console, warn() {} },
  );
  return { api, calls, answers };
}

test("details opened before stay readable when the connection is gone", async () => {
  let up = true;
  const { api, calls } = client(async () => {
    if (!up) throw new TypeError("network");
    return Response.json({ id: 1, title: "Film" });
  });
  assert.equal((await api.get("key", "movie/1")).title, "Film");
  up = false;
  assert.equal((await api.get("key", "movie/1")).title, "Film");
  assert.equal(calls.length, 2);
  await api.get("key", "movie/1");
  assert.equal(calls.length, 2, "a known outage is not asked again at once");
  assert.equal(await api.get("key", "movie/2"), null);
});

test("nothing is requested for a kept answer while Windows reports no network", async () => {
  const online = { onLine: true };
  const { api, calls } = client(async () => Response.json({ id: 1 }), online);
  await api.get("key", "tv/1");
  online.onLine = false;
  assert.deepEqual(await api.get("key", "tv/1"), { id: 1 });
  assert.equal(calls.length, 1);
});

test("a title TMDB says it does not have is not replaced by an old answer", async () => {
  let status = 200;
  const { api } = client(async () => Response.json({ id: 1 }, { status }));
  await api.get("key", "movie/1");
  status = 404;
  assert.equal(await api.get("key", "movie/1"), null);
});

test("the API key is never part of what is stored, and searches are not kept", () => {
  const key = offlineKey("https://api.themoviedb.org/3/movie/1?api_key=secret&language=ar");
  assert.equal(key, "/3/movie/1?language=ar");
  assert.equal(isKeptOffline("search/movie"), false);
  assert.equal(isKeptOffline("movie/1/credits"), true);
});
