import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types needs the .ts extension.
import { allocateCardEarnings } from "./payoutOffsets.ts";

test("card earnings pay commission first, oldest trip first", () => {
  const r = allocateCardEarnings([
    { id: "b", earnedAt: "2026-12-13T11:00:00Z", payableCents: 11815 },
    { id: "a", earnedAt: "2026-11-14T18:00:00Z", payableCents: 5695 },
  ], 71450);
  assert.deepEqual(r.map(x => [x.id, x.toCommissionCents, x.payoutDueCents]), [["a", 5695, 0], ["b", 11815, 0]]);
});

test("only what is left after commission becomes payout", () => {
  const r = allocateCardEarnings([
    { id: "a", earnedAt: "2026-12-01T00:00:00Z", payableCents: 10000 },
    { id: "b", earnedAt: "2026-12-02T00:00:00Z", payableCents: 10000 },
  ], 12000);
  assert.deepEqual(r.map(x => [x.toCommissionCents, x.payoutDueCents]), [[10000, 0], [2000, 8000]]);
});

test("nothing owed: the whole share is payout", () => {
  const r = allocateCardEarnings([{ id: "a", earnedAt: "x", payableCents: 5000 }], 0);
  assert.equal(r[0].payoutDueCents, 5000);
});
