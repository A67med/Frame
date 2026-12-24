/**
 * Frame used to sign in to Letterboxd through Stremboxd and build its addon
 * addresses itself. That integration is gone: nothing here talks to a server.
 * What remains deletes the sign-in token and settings it left on this computer
 * and keeps older backups from bringing them back.
 */
const SESSION_KEY = "harbor.letterboxd.session.v1";
const SETTINGS_KEY_PREFIX = "harbor.settings";
const SETTINGS_FIELD = "letterboxd";

export function isStremboxdSessionKey(key: string): boolean {
  return key === SESSION_KEY || key.startsWith(`${SESSION_KEY}.`);
}

/** The same settings text without the integration's fields, or the input when it has none. */
export function withoutStremboxdSettings(text: string): string {
  if (!text.includes(`"${SETTINGS_FIELD}"`)) return text;
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return text;
    if (!(SETTINGS_FIELD in value)) return text;
    const { [SETTINGS_FIELD]: _removed, ...rest } = value as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return text;
  }
}

/** One backup or storage entry, cleaned. Null means the entry must not be kept at all. */
export function withoutStremboxdEntry(key: string, value: string): string | null {
  if (isStremboxdSessionKey(key)) return null;
  return key.startsWith(SETTINGS_KEY_PREFIX) ? withoutStremboxdSettings(value) : value;
}

/** Deletes what the integration stored. Safe to run on every start. */
export function purgeStremboxd(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value == null) continue;
      const cleaned = withoutStremboxdEntry(key, value);
      if (cleaned == null) localStorage.removeItem(key);
      else if (cleaned !== value) localStorage.setItem(key, cleaned);
    }
  } catch (error) {
    console.warn("[settings] could not clear the retired Letterboxd sign-in", error);
  }
}
