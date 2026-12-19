import test from "node:test";
import assert from "node:assert/strict";
import {
  audienceRoles, broadcastEventKey, broadcastHourWarning, chunk, isBroadcastAudience, landingUrl, validateBroadcast,
  BROADCAST_BODY_MAX, BROADCAST_TITLE_MAX, BROADCAST_TEMPLATES, templatesFor,
// @ts-expect-error Node strip-types tests require an explicit extension.
} from "./broadcastRules.ts";

test("audiences map to roles", () => {
  assert.deepEqual(audienceRoles("customers"), ["customer"]);
  assert.deepEqual(audienceRoles("drivers"), ["driver"]);
  assert.deepEqual(audienceRoles("both"), ["customer", "driver"]);
  assert.equal(isBroadcastAudience("both"), true);
  assert.equal(isBroadcastAudience("admins"), false);
  assert.equal(isBroadcastAudience(undefined), false);
});

test("each role lands on its own screen", () => {
  assert.equal(landingUrl("customer"), "/book");
  assert.equal(landingUrl("driver"), "/driver");
  assert.equal(landingUrl("admin"), "/admin");
});

test("message is trimmed and checked", () => {
  assert.deepEqual(validateBroadcast({ title: "  Hi  there ", body: " Book now " }), { ok: true, draft: { title: "Hi there", body: "Book now" } });
  assert.equal(validateBroadcast({ title: "", body: "x" }).ok, false);
  assert.equal(validateBroadcast({ title: "x", body: "   " }).ok, false);
  assert.equal(validateBroadcast({ title: "x".repeat(BROADCAST_TITLE_MAX + 1), body: "x" }).ok, false);
  assert.equal(validateBroadcast({ title: "x", body: "x".repeat(BROADCAST_BODY_MAX + 1) }).ok, false);
  assert.equal(validateBroadcast({ title: "x".repeat(BROADCAST_TITLE_MAX), body: "x".repeat(BROADCAST_BODY_MAX) }).ok, true);
});

test("late-night warning uses SAST", () => {
  assert.equal(broadcastHourWarning(new Date("2026-12-19T14:00:00Z")), null); // 16:00
  assert.notEqual(broadcastHourWarning(new Date("2026-12-19T19:30:00Z")), null); // 21:30
  assert.notEqual(broadcastHourWarning(new Date("2026-12-19T04:00:00Z")), null); // 06:00
  assert.equal(broadcastHourWarning(new Date("2026-12-19T05:00:00Z")), null); // 07:00
});

test("chunking keeps everyone once", () => {
  const ids = Array.from({ length: 563 }, (_, i) => i);
  const parts = chunk(ids, 50);
  assert.equal(parts.length, 12);
  assert.equal(parts.flat().length, 563);
  assert.deepEqual(chunk([], 50), []);
});

test("event key names the broadcast and role", () => {
  assert.equal(broadcastEventKey("abc", "driver"), "broadcast:driver:abc");
});

test("every ready-made message passes the length rules", () => {
  const ids = new Set<string>();
  for (const t of BROADCAST_TEMPLATES) {
    assert.equal(validateBroadcast(t).ok, true, t.id);
    assert.equal(ids.has(t.id), false, `duplicate ${t.id}`);
    ids.add(t.id);
  }
  assert.ok(templatesFor(["customer"]).every((t: { role: string }) => t.role === "customer"));
  assert.ok(templatesFor(["driver"]).length >= 3);
});
