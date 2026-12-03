/** Scheduled ride rules (owner decisions, 3 Dec 2026). Pure so they can be tested. */
export const SCHEDULE_MIN_LEAD_MIN = 60;        // book at least 1 hour ahead
export const SCHEDULE_MAX_DAYS = 7;             // up to 7 days ahead
export const SCHEDULE_CANCEL_CUTOFF_MIN = 30;   // customer may cancel until 30 min before
export const SCHEDULE_ACTIVATE_MIN = 20;        // offer goes live / "time to go" 20 min before
export const SCHEDULE_RESERVE_RELEASE_MIN = 60; // a driver may drop a reservation until 1 hour before
export const SCHEDULE_CHECKIN_MIN = 5;          // "are you on your way?" 5 min before
export const SCHEDULE_NO_DRIVER_GRACE_MIN = 10; // keep searching 10 min after pickup time
export const SCHEDULE_CANCEL_REFUND_PERCENT = 90; // customer cancels: 90% back (10% fees)
export const SCHEDULE_NO_DRIVER_REFUND_PERCENT = 100; // no driver found: full refund

const min = (m: number) => m * 60_000;

export function scheduleWindow(now = Date.now()) {
  return { earliest: new Date(now + min(SCHEDULE_MIN_LEAD_MIN)), latest: new Date(now + SCHEDULE_MAX_DAYS * 24 * 3600_000) };
}

/** null when OK, otherwise a message for the customer. */
export function scheduleTimeProblem(when: Date | null, now = Date.now()) {
  if (!when || Number.isNaN(when.getTime())) return "Choose the date and time for your pickup.";
  const { earliest, latest } = scheduleWindow(now);
  if (when.getTime() < earliest.getTime() - 60_000) return "Scheduled rides must be booked at least 1 hour ahead.";
  if (when.getTime() > latest.getTime()) return "Scheduled rides can be booked up to 7 days ahead.";
  return null;
}

export const activationAt = (scheduledFor: Date) => new Date(scheduledFor.getTime() - min(SCHEDULE_ACTIVATE_MIN));
export const cancelDeadline = (scheduledFor: Date) => new Date(scheduledFor.getTime() - min(SCHEDULE_CANCEL_CUTOFF_MIN));
export const canCustomerCancel = (scheduledFor: Date, now = Date.now()) => now <= cancelDeadline(scheduledFor).getTime();
export const canDriverRelease = (scheduledFor: Date, now = Date.now()) => now <= scheduledFor.getTime() - min(SCHEDULE_RESERVE_RELEASE_MIN);
export const refundCents = (paidCents: number, reason: "customer_cancelled" | "no_driver") =>
  Math.round(paidCents * (reason === "no_driver" ? SCHEDULE_NO_DRIVER_REFUND_PERCENT : SCHEDULE_CANCEL_REFUND_PERCENT) / 100);
