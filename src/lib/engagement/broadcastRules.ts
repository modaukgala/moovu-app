/** Pure rules for admin broadcast notifications (kept separate so they can be unit-tested). */

export type BroadcastAudience = "customers" | "drivers" | "both";
export type BroadcastRole = "customer" | "driver";

export const BROADCAST_TITLE_MAX = 60;
export const BROADCAST_BODY_MAX = 180;
/** A second broadcast to the same group within this window is refused (stops double-taps and repeats). */
export const BROADCAST_COOLDOWN_MINUTES = 10;
/** How many people go into one send call, and how many calls run at once. */
export const BROADCAST_CHUNK_SIZE = 50;
export const BROADCAST_PARALLEL_CHUNKS = 4;

export function isBroadcastAudience(value: unknown): value is BroadcastAudience {
  return value === "customers" || value === "drivers" || value === "both";
}

export function audienceRoles(audience: BroadcastAudience): BroadcastRole[] {
  if (audience === "customers") return ["customer"];
  if (audience === "drivers") return ["driver"];
  return ["customer", "driver"];
}

/** Where tapping the notification opens the app. */
export function landingUrl(role: BroadcastRole | "admin") {
  if (role === "driver") return "/driver";
  if (role === "admin") return "/admin";
  return "/book";
}

export type BroadcastDraft = { title: string; body: string };

/** Trim and check the message. Returns the clean text or a plain-language problem. */
export function validateBroadcast(raw: { title?: unknown; body?: unknown }):
  { ok: true; draft: BroadcastDraft } | { ok: false; error: string } {
  const title = String(raw.title ?? "").replace(/\s+/g, " ").trim();
  const body = String(raw.body ?? "").replace(/[ \t]+/g, " ").trim();
  if (!title) return { ok: false, error: "Write a title." };
  if (!body) return { ok: false, error: "Write the message." };
  if (title.length > BROADCAST_TITLE_MAX) return { ok: false, error: `Keep the title under ${BROADCAST_TITLE_MAX} characters (it's ${title.length}).` };
  if (body.length > BROADCAST_BODY_MAX) return { ok: false, error: `Keep the message under ${BROADCAST_BODY_MAX} characters (it's ${body.length}). Phones cut off long messages.` };
  return { ok: true, draft: { title, body } };
}

/** Africa/Johannesburg is UTC+2 all year. People don't like pushes before 07:00 or after 21:00. */
export function broadcastHourWarning(now = new Date()): string | null {
  const hour = (now.getUTCHours() + 2) % 24;
  if (hour < 7 || hour >= 21) return "It's late or early right now. People may find a notification at this hour annoying, and some will switch MOOVU notifications off.";
  return null;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Event key shared by every person in one broadcast, so each person is logged once per broadcast. */
export function broadcastEventKey(id: string, role: BroadcastRole | "admin") {
  return `broadcast:${role}:${id}`;
}
