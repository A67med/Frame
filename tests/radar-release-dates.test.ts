// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";
import { addDays, localIsoDay, releaseDay, yearAgo } from "../src/lib/radar/release-dates.ts";

test("Cairo civil dates follow winter and summer offsets regardless of the OS timezone", () => {
  assert.equal(localIsoDay(Date.parse("2025-01-03T21:30:00Z")), "2025-01-03");
  assert.equal(releaseDay("2025-06-03T21:30:00Z"), "2025-06-04");
  assert.equal(releaseDay("2025-06-03T00:10:00+09:00"), "2025-06-02");
  assert.equal(releaseDay("2025-06-03"), "2025-06-03");
  assert.equal(releaseDay("2025-06-03T00:00:00.000Z", true), "2025-06-03");
  for (const invalid of ["2025-02-31", "2025-02-31T00:00:00Z", "2025-06-03T20:00:00", "2025", ""])
    assert.equal(releaseDay(invalid), undefined);
});
test("calendar arithmetic preserves the rolling twelve month boundary", () => {
  assert.equal(yearAgo("2024-03-01"), "2023-03-01");
  assert.equal(yearAgo("2024-02-29"), "2023-02-28");
  assert.equal(addDays("2024-03-01", -1), "2024-02-29");
});
