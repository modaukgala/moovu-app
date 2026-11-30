import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types tests require an explicit extension.
import { rideReminderSlot, mayRemind } from "./rideReminderPolicy.ts";

// 2026-11-30 is a Monday. Times are UTC (SAST = UTC+2).
test("slots follow the day", () => {
  assert.equal(rideReminderSlot(new Date("2026-11-30T05:00:00Z"))?.key, "morning");
  assert.equal(rideReminderSlot(new Date("2026-11-30T10:00:00Z"))?.key, "lunch");
  assert.equal(rideReminderSlot(new Date("2026-11-30T08:00:00Z"))?.key, "payday"); // 30th, 10:00
  assert.equal(rideReminderSlot(new Date("2026-12-05T08:00:00Z"))?.key, "weekend"); // Sat 5th
  assert.equal(rideReminderSlot(new Date("2026-12-04T15:00:00Z"))?.key, "evening"); // Fri 17:00
  assert.equal(rideReminderSlot(new Date("2026-11-30T20:00:00Z")), null); // 22:00
  assert.equal(rideReminderSlot(new Date("2026-12-05T05:00:00Z")), null); // Sat 07:00
});
test("one a day, three a week", () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  assert.equal(mayRemind([], now, "2026-11-30", []), true);
  assert.equal(mayRemind([now - 3600e3], now, "2026-11-30", ["2026-11-30"]), false);
  const three = [1, 2, 3].map((d) => now - d * 86400e3);
  assert.equal(mayRemind(three, now, "2026-11-30", ["2026-11-29"]), false);
  assert.equal(mayRemind(three.slice(0, 2), now, "2026-11-30", []), true);
});
