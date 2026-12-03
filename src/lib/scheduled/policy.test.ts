import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types tests require an explicit extension.
import { scheduleTimeProblem, canCustomerCancel, canDriverRelease, refundCents, activationAt } from "./policy.ts";

const now = Date.parse("2026-12-03T10:00:00Z");
const at = (mins: number) => new Date(now + mins * 60_000);

test("booking window: 1 hour to 7 days ahead", () => {
  assert.match(scheduleTimeProblem(at(30), now)!, /1 hour/);
  assert.equal(scheduleTimeProblem(at(60), now), null);
  assert.equal(scheduleTimeProblem(at(7 * 24 * 60), now), null);
  assert.match(scheduleTimeProblem(at(7 * 24 * 60 + 5), now)!, /7 days/);
  assert.match(scheduleTimeProblem(null, now)!, /Choose/);
});
test("cancel until 30 min before; drivers release until 1 hour before", () => {
  assert.equal(canCustomerCancel(at(31), now), true);
  assert.equal(canCustomerCancel(at(29), now), false);
  assert.equal(canDriverRelease(at(61), now), true);
  assert.equal(canDriverRelease(at(59), now), false);
});
test("refunds: 90% when the customer cancels, 100% when no driver", () => {
  assert.equal(refundCents(6700, "customer_cancelled"), 6030);
  assert.equal(refundCents(6700, "no_driver"), 6700);
  assert.equal(activationAt(at(60)).getTime(), at(40).getTime());
});
