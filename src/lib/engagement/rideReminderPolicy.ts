/** Customer "ride reminder" push rules. Pure so they can be tested. */

export const RIDE_REMINDER_MIN_FRESH_DRIVERS = 3;
export const RIDE_REMINDER_MAX_PER_WEEK = 3;

export type RideReminderSlot = { key: string; title: string; body: string };

/** SAST date parts for a moment. */
export function sast(now: Date) {
  const local = new Date(now.getTime() + 2 * 3600 * 1000);
  return { hour: local.getUTCHours(), weekday: local.getUTCDay(), day: local.getUTCDate(),
    date: local.toISOString().slice(0, 10) };
}

/** Which message (if any) goes out this hour. The job runs once an hour, on the hour. */
export function rideReminderSlot(now = new Date()): RideReminderSlot | null {
  const { hour, weekday, day } = sast(now);
  const weekend = weekday === 0 || weekday === 6;
  const payday = day >= 25 || day === 1;
  if (!weekend && hour === 7) return { key: "morning", title: "Drivers are online near you",
    body: "Get to work on time with MOOVU. Book in seconds and see your fare first." };
  if (!weekend && hour === 12) return { key: "lunch", title: "Need a quick trip?",
    body: "MOOVU drivers are nearby. Book a ride in seconds." };
  if (hour === 10 && payday) return { key: "payday", title: "Going shopping?",
    body: "Skip the queue for a taxi. Book a MOOVU ride to the mall and back." };
  if (hour === 10 && weekend) return { key: "weekend", title: "Weekend plans?",
    body: "MOOVU drivers are online. Get where you're going, the easy way." };
  if (hour === 17 && (weekday === 5 || weekday === 6)) return { key: "evening", title: "Going out tonight?",
    body: "Ride safe with MOOVU. Drivers are online near you." };
  return null;
}

/** Whether a customer may get a reminder now, given when they last got them. */
export function mayRemind(sentAt: number[], nowMs: number, today: string, sentDates: string[]) {
  if (sentDates.includes(today)) return false;
  const weekAgo = nowMs - 7 * 24 * 3600 * 1000;
  return sentAt.filter((t) => t >= weekAgo).length < RIDE_REMINDER_MAX_PER_WEEK;
}
