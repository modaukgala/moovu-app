import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types needs the .ts extension.
import { headingWarning, pickupEstimate, stageOf } from "./mapStages.ts";

test("stages follow trip status", () => {
  assert.equal(stageOf("assigned"), "to_pickup");
  assert.equal(stageOf("arrived"), "arrived");
  assert.equal(stageOf("ongoing"), "on_trip");
  assert.equal(stageOf("offered"), "waiting");
});

test("pickup estimate is a free road approximation", () => {
  const e = pickupEstimate({ lat: -25.0, lng: 29.0 }, { lat: -25.0, lng: 29.0 });
  assert.equal(e.km, 0);
  assert.equal(e.minutes, 1);
  const f = pickupEstimate({ lat: -25.0, lng: 29.0 }, { lat: -25.018, lng: 29.0 });
  assert.ok(f.km > 2 && f.km < 3);
});

test("warns on stale GPS and on a driver not getting closer", () => {
  const now = 10 * 60_000;
  assert.equal(headingWarning({ now, lastSeenMs: now - 3 * 60_000, km: 2, history: [] }), "stale_gps");
  assert.equal(headingWarning({ now, lastSeenMs: now, km: 2, history: [{ at: now - 4 * 60_000, km: 2 }] }), "not_closer");
  assert.equal(headingWarning({ now, lastSeenMs: now, km: 1.5, history: [{ at: now - 4 * 60_000, km: 2 }] }), null);
  assert.equal(headingWarning({ now, lastSeenMs: now, km: 0.2, history: [{ at: now - 4 * 60_000, km: 0.2 }] }), null);
  assert.equal(headingWarning({ now, lastSeenMs: now, km: 2, history: [{ at: now - 60_000, km: 2 }] }), null);
});
