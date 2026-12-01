const cairo = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Cairo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function localIsoDay(ms = Date.now()): string {
  return cairo.format(ms);
}

export function isDateOnly(value: unknown): value is `${number}-${number}-${number}` {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}

export function yearAgo(day: string): string {
  const candidate = String(Number(day.slice(0, 4)) - 1) + day.slice(4);
  return isDateOnly(candidate) ? candidate : candidate.slice(0, 8) + "28";
}

export function releaseDay(value: unknown, tmdbCalendar = false): string | undefined {
  if (isDateOnly(value)) return value;
  if (
    typeof value !== "string" ||
    !isDateOnly(value.slice(0, 10)) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)
  )
    return;
  // TMDB serializes calendar dates as midnight UTC. TVmaze airstamp is an instant.
  if (tmdbCalendar && /T00:00:00(?:\.0+)?Z$/.test(value)) return value.slice(0, 10);
  const time = Date.parse(value);
  return Number.isFinite(time) ? localIsoDay(time) : undefined;
}
