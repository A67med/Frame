import { idbCacheGet, idbCacheSet, idbCacheKeys, idbCacheDelete } from "@/lib/idb-cache";
import type { Collector, RadarEvent } from "./radar";

export type Snapshot = {
  items: RadarEvent[];
  updated: number;
  attempted: number;
  failures: number;
  stale: boolean;
  pages?: number;
};
const prefix = "frame.radar.v1/";
const limit = 48;
const jobs = new Map<
  string,
  {
    promise: Promise<Snapshot>;
    controller: AbortController;
    listeners: Set<(rows: RadarEvent[]) => void>;
  }
>();

export async function readSnapshot(key: string): Promise<Snapshot | undefined> {
  const entry = await idbCacheGet(prefix + key);
  const data = entry?.data as Snapshot | undefined;
  return Array.isArray(data?.items) ? data : undefined;
}

async function save(key: string, value: Snapshot) {
  await idbCacheSet(prefix + key, { at: value.attempted, data: value });
  const keys = (await idbCacheKeys()).filter((k) => k.startsWith(prefix));
  if (keys.length <= limit) return;
  const entries = await Promise.all(
    keys.map(async (k) => ({ k, at: (await idbCacheGet(k))?.at ?? 0 })),
  );
  await Promise.all(
    entries
      .sort((a, b) => a.at - b.at)
      .slice(0, keys.length - limit)
      .map((e) => idbCacheDelete(e.k)),
  );
}

export function reconcile(
  previous: Snapshot | undefined,
  fresh: Map<string, RadarEvent>,
  failures: number,
  now: number,
): Snapshot {
  const items = new Map(failures ? previous?.items.map((e) => [e.key, e]) : []);
  for (const row of fresh.values()) {
    const old = items.get(row.key);
    if (old?.people && row.people) {
      const people = new Map(old.people.map((p) => [p.id, p]));
      for (const p of row.people) people.set(p.id, p);
      items.set(row.key, { ...row, people: [...people.values()] });
    } else items.set(row.key, row);
  }
  return {
    items: [...items.values()],
    updated: failures ? (previous?.updated ?? 0) : now,
    attempted: now,
    failures,
    stale: !!failures && !!previous?.items.length,
  };
}

export function synchronize(
  key: string,
  previous: Snapshot | undefined,
  collect: (sink: Collector) => Promise<void>,
  progress: (rows: RadarEvent[]) => void,
) {
  let job = jobs.get(key);
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController();
    const listeners = new Set<(rows: RadarEvent[]) => void>();
    const rows = new Map<string, RadarEvent>();
    let failures = 0;
    let pages = previous?.pages;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const promise = Promise.resolve()
      .then(async () => {
        try {
          await collect({
            signal: controller.signal,
            pageCount: (count) => {
              pages = count;
            },
            failed: () => {
              failures++;
            },
            add: (batch) => {
              if (controller.signal.aborted || !batch.length) return;
              for (const row of batch) rows.set(row.key, row);
              if (!timer)
                timer = setTimeout(() => {
                  timer = undefined;
                  const result = reconcile(previous, rows, 1, 0).items;
                  for (const listener of listeners) listener(result);
                }, 180);
            },
          });
        } catch {
          controller.signal.throwIfAborted();
          failures++;
        }
        controller.signal.throwIfAborted();
        const next = reconcile(previous, rows, failures, Date.now());
        if (pages !== undefined) next.pages = pages;
        await save(key, next);
        return next;
      })
      .finally(() => {
        clearTimeout(timer);
        if (jobs.get(key)?.controller === controller) jobs.delete(key);
      });
    job = { promise, controller, listeners };
    jobs.set(key, job);
  }
  const shared = job;
  shared.listeners.add(progress);
  return {
    promise: shared.promise,
    release: () => {
      shared.listeners.delete(progress);
      if (!shared.listeners.size) shared.controller.abort();
    },
  };
}
