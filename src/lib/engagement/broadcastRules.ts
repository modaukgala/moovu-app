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

export type BroadcastTemplate = { id: string; role: BroadcastRole; label: string; title: string; body: string };

/**
 * Ready-made messages the admin can pick with one tap (and still edit).
 * Only promise what the app always does: no discounts unless a promo really exists.
 */
export const BROADCAST_TEMPLATES: BroadcastTemplate[] = [
  { id: "c-drivers-online", role: "customer", label: "Drivers online now",
    title: "🚗 MOOVU drivers are online near you", body: "Need to go somewhere? Open MOOVU and book now. Your driver comes to your door. Cash or card." },
  { id: "c-festive-shopping", role: "customer", label: "Festive shopping",
    title: "🎄 Festive shopping? Get a lift home", body: "Skip the taxi queue with your shopping bags. Book a MOOVU ride home in seconds. Cash accepted." },
  { id: "c-safe-tonight", role: "customer", label: "Get home safe tonight",
    title: "🌙 Get home safe tonight", body: "Going out? Book a MOOVU ride home with a local driver. Drivers are online this evening. Cash or card." },
  { id: "c-new-year", role: "customer", label: "New Year's Eve",
    title: "🎆 New Year's Eve: get home safe", body: "Celebrating tonight? Don't walk or wait. Book a MOOVU ride home. Drivers are online until late." },
  { id: "c-errands", role: "customer", label: "Payday errands",
    title: "🛒 Errands made easy", body: "Shops, bank, family visits: MOOVU takes you there and back. Book now and pay cash or card." },
  { id: "c-miss-you", role: "customer", label: "We miss you",
    title: "👋 We miss you!", body: "It's been a while. MOOVU drivers are ready to pick you up. Open the app and book your next ride." },
  { id: "d-evening-busy", role: "driver", label: "Evenings are busy",
    title: "🔥 Riders are requesting tonight", body: "Evenings are the busiest time. Go online from 17:00 to 22:00 so no ride request goes unanswered." },
  { id: "d-go-online", role: "driver", label: "Go online now",
    title: "📍 Customers are booking now", body: "Ride requests are coming in. Open the MOOVU driver app and go online to catch them." },
  { id: "d-festive", role: "driver", label: "Festive season",
    title: "💰 December is busy, stay online", body: "Lots of people need rides this festive season. Stay online longer today and grow your earnings." },
  { id: "d-accept", role: "driver", label: "Accept, don't cancel",
    title: "🙏 Accept and complete in the app", body: "Every trip you accept and complete in the app builds customer trust and brings more bookings for all drivers." },
  { id: "d-new-year", role: "driver", label: "New Year's Eve",
    title: "🎆 Tonight is the busiest night", body: "New Year's Eve: many people need a safe ride home. Plan to be online tonight and keep your phone charged." },
];

export function templatesFor(roles: BroadcastRole[]) {
  return BROADCAST_TEMPLATES.filter((t) => roles.includes(t.role));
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
