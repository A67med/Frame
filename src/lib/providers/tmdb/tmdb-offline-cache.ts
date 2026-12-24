/**
 * Answers TMDB gave before, kept for when it cannot be reached. Fresh answers
 * always win; this never delays or replaces a working connection.
 */
const DB_NAME = "frame-tmdb-offline";
const DB_VERSION = 1;
const STORE = "answers";
const BY_AGE = "at";

const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ANSWERS = 4000;
/** Larger answers are full season or credit lists that would crowd out the rest. */
const MAX_ANSWER_CHARS = 400_000;
const PRUNE_EVERY = 200;

type Answer = { at: number; size: number; text: string };

let dbPromise: Promise<IDBDatabase | null> | null = null;
let writes = 0;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE).createIndex(BY_AGE, "at");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function done<T>(request: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

async function store(mode: IDBTransactionMode): Promise<IDBObjectStore | null> {
  const db = await openDb();
  try {
    return db ? db.transaction(STORE, mode).objectStore(STORE) : null;
  } catch {
    return null;
  }
}

/** The address without the user's API key, which must not be written to disk. */
export function offlineKey(target: string): string {
  const url = new URL(target);
  url.searchParams.delete("api_key");
  return `${url.pathname}?${url.searchParams}`;
}

/** Search answers depend on what was typed and would only fill the cache. */
export function isKeptOffline(path: string): boolean {
  return !/^(search|account|authentication|configuration)\b/.test(path);
}

export async function rememberAnswer(target: string, data: unknown): Promise<void> {
  if (data == null) return;
  const text = JSON.stringify(data);
  if (text.length > MAX_ANSWER_CHARS) return;
  const answers = await store("readwrite");
  if (!answers) return;
  await done(
    answers.put({ at: Date.now(), size: text.length, text } satisfies Answer, offlineKey(target)),
  );
  writes += 1;
  if (writes % PRUNE_EVERY === 1) await prune();
}

export async function recallAnswer<T>(target: string): Promise<T | null> {
  const answers = await store("readonly");
  if (!answers) return null;
  const answer = await done<Answer | undefined>(answers.get(offlineKey(target)));
  if (!answer || Date.now() - answer.at > MAX_AGE_MS) return null;
  try {
    return JSON.parse(answer.text) as T;
  } catch {
    return null;
  }
}

async function prune(): Promise<void> {
  const answers = await store("readwrite");
  if (!answers) return;
  let excess = ((await done(answers.count())) ?? 0) - MAX_ANSWERS;
  const oldest = Date.now() - MAX_AGE_MS;
  await new Promise<void>((resolve) => {
    const request = answers.index(BY_AGE).openCursor();
    request.onerror = () => resolve();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || (excess <= 0 && (cursor.key as number) >= oldest)) {
        resolve();
        return;
      }
      cursor.delete();
      excess -= 1;
      cursor.continue();
    };
  });
}

export async function offlineAnswersUsage(): Promise<{ count: number; bytes: number }> {
  const answers = await store("readonly");
  if (!answers) return { count: 0, bytes: 0 };
  return new Promise((resolve) => {
    let count = 0;
    let bytes = 0;
    const request = answers.openCursor();
    request.onerror = () => resolve({ count, bytes });
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve({ count, bytes });
        return;
      }
      count += 1;
      bytes += (cursor.value as Answer).size;
      cursor.continue();
    };
  });
}

export async function clearOfflineAnswers(): Promise<void> {
  const answers = await store("readwrite");
  if (answers) await done(answers.clear());
}
