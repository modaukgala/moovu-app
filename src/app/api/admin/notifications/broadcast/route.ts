import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isFinancialAdminRole, requireAdminUser } from "@/lib/auth/admin";
import { sendPushSafe } from "@/lib/push-server";
import {
  audienceRoles, broadcastEventKey, broadcastHourWarning, chunk, isBroadcastAudience, landingUrl, validateBroadcast,
  BROADCAST_CHUNK_SIZE, BROADCAST_COOLDOWN_MINUTES, BROADCAST_PARALLEL_CHUNKS, type BroadcastRole,
} from "@/lib/engagement/broadcastRules";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
type Auth = Awaited<ReturnType<typeof requireAdminUser>> & { ok: true };
type Db = Auth["supabaseAdmin"];

/** Everyone in one role who has at least one phone that can receive notifications. */
async function reachableUserIds(db: Db, role: BroadcastRole) {
  const ids = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("fcm_tokens").select("user_id")
      .eq("role", role).eq("is_active", true).eq("enabled", true).is("invalidated_at", null)
      .order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) if (row.user_id) ids.add(String(row.user_id));
    if (!data || data.length < 1000) break;
  }
  return [...ids];
}

async function recentBroadcast(db: Db, role: BroadcastRole) {
  const since = new Date(Date.now() - BROADCAST_COOLDOWN_MINUTES * 60_000).toISOString();
  const { data } = await db.from("app_notifications").select("created_at")
    .eq("role", role).like("event_key", `broadcast:${role}:%`).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(1);
  return data?.[0]?.created_at as string | undefined;
}

/** Resolve one chosen customer or driver to their app login. */
async function resolvePerson(db: Db, kind: BroadcastRole, id: string) {
  if (kind === "customer") {
    const { data } = await db.from("customers").select("auth_user_id,first_name,last_name").eq("id", id).maybeSingle();
    return data?.auth_user_id ? { userId: String(data.auth_user_id), name: `${data.first_name ?? ""} ${data.last_name ?? ""}`.trim() || "Customer" } : null;
  }
  const [{ data: account }, { data: driver }] = await Promise.all([
    db.from("driver_accounts").select("user_id").eq("driver_id", id).maybeSingle(),
    db.from("drivers").select("first_name,last_name").eq("id", id).maybeSingle(),
  ]);
  return account?.user_id ? { userId: String(account.user_id), name: `${driver?.first_name ?? ""} ${driver?.last_name ?? ""}`.trim() || "Driver" } : null;
}

type HistoryRow = { event_key: string | null; role: string | null; title: string | null; body: string | null; delivery_status: string | null; created_at: string };

/** Past broadcasts (last 30 days), one line each: what was sent, to which group, how many people. */
async function broadcastHistory(db: Db) {
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const rows: HistoryRow[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await db.from("app_notifications").select("event_key,role,title,body,delivery_status,created_at")
      .like("event_key", "broadcast:%").gte("created_at", since).order("created_at", { ascending: false }).range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as HistoryRow[]));
    if (!data || data.length < 1000) break;
  }
  const groups = new Map<string, { id: string; role: string; title: string; body: string; sentAt: string; people: number; reached: number; noPhone: number }>();
  for (const row of rows) {
    const key = String(row.event_key);
    if (key.startsWith("broadcast:admin:")) continue;
    const g = groups.get(key) ?? { id: key, role: String(row.role ?? ""), title: row.title ?? "", body: row.body ?? "", sentAt: row.created_at, people: 0, reached: 0, noPhone: 0 };
    g.people += 1;
    if (row.delivery_status === "sent") g.reached += 1;
    if (row.delivery_status === "no_tokens") g.noPhone += 1;
    if (row.created_at < g.sentAt) g.sentAt = row.created_at;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.sentAt.localeCompare(a.sentAt)).slice(0, 30);
}

async function guard(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return { error: NextResponse.json({ ok: false, error: auth.error }, { status: auth.status }) };
  if (!isFinancialAdminRole(auth.profile?.role)) {
    return { error: NextResponse.json({ ok: false, error: "Only the owner or an admin can send to everyone." }, { status: 403 }) };
  }
  return { auth };
}

/** GET: how many people each group would reach right now. */
export async function GET(req: Request) {
  const { auth, error } = await guard(req);
  if (error) return error;
  try {
    if (new URL(req.url).searchParams.get("history") === "1") {
      return NextResponse.json({ ok: true, history: await broadcastHistory(auth.supabaseAdmin) }, { headers: NO_STORE });
    }
    const [customers, drivers] = await Promise.all([
      reachableUserIds(auth.supabaseAdmin, "customer"),
      reachableUserIds(auth.supabaseAdmin, "driver"),
    ]);
    return NextResponse.json({ ok: true, counts: { customers: customers.length, drivers: drivers.length }, hourWarning: broadcastHourWarning() }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't count who can receive notifications." }, { status: 500 });
  }
}

/**
 * POST { audience, title, body, mode: "test" | "send" | "person", confirmRecipients, kind, id }
 * "test" sends only to the admin's own devices. "send" goes to everyone in the group and needs
 * confirmRecipients to match the count the admin was shown. "person" goes to one customer or driver.
 */
export async function POST(req: Request) {
  const { auth, error } = await guard(req);
  if (error) return error;
  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw) return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  const checked = validateBroadcast(raw);
  if (!checked.ok) return NextResponse.json({ ok: false, error: checked.error }, { status: 400 });
  const { title, body } = checked.draft;
  const db = auth.supabaseAdmin;
  const id = randomUUID();

  if (raw.mode === "test") {
    const result = await sendPushSafe({
      userIds: [auth.user.id], role: "admin", title: `[Test] ${title}`, body, url: landingUrl("admin"),
      data: { type: "broadcast_test" }, notificationEventKey: broadcastEventKey(id, "admin"),
    });
    const delivered = Number(result.delivered ?? 0);
    return NextResponse.json({
      ok: true, test: true, delivered,
      explanation: delivered > 0
        ? "Test sent to your own phone. Check how it looks before sending to everyone."
        : "The test didn't reach your phone. Turn on notifications for this admin login (button at the top of this page) and try again.",
    }, { headers: NO_STORE });
  }

  if (raw.mode === "person") {
    const kind = raw.kind === "customer" || raw.kind === "driver" ? raw.kind : null;
    const personId = String(raw.id ?? "");
    if (!kind || !/^[0-9a-f-]{36}$/i.test(personId)) return NextResponse.json({ ok: false, error: "Choose a customer or driver." }, { status: 400 });
    const person = await resolvePerson(db, kind, personId);
    if (!person) return NextResponse.json({ ok: false, error: "This person has no app login linked, so they can't get notifications." }, { status: 404 });
    const result = await sendPushSafe({
      userIds: [person.userId], role: kind, title, body, url: landingUrl(kind),
      data: { type: "admin_direct", sent_by: auth.user.id }, notificationEventKey: `direct:${kind}:${id}`,
    });
    const delivered = Number(result.delivered ?? 0);
    console.info("[broadcast] direct message", { by: auth.user.id, kind, personId, delivered });
    return NextResponse.json({
      ok: true, person: true, delivered,
      explanation: delivered > 0
        ? `Sent to ${person.name} (${delivered} phone${delivered === 1 ? "" : "s"}).`
        : `${person.name} has no phone that can receive notifications. Ask them to open MOOVU, sign in and allow notifications.`,
    }, { headers: NO_STORE });
  }

  if (raw.mode !== "send" || !isBroadcastAudience(raw.audience)) {
    return NextResponse.json({ ok: false, error: "Choose who to send to." }, { status: 400 });
  }
  const roles = audienceRoles(raw.audience);

  for (const role of roles) {
    const last = await recentBroadcast(db, role);
    if (last) {
      return NextResponse.json({
        ok: false,
        error: `A broadcast already went to ${role}s at ${new Date(last).toLocaleTimeString("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit" })}. Wait ${BROADCAST_COOLDOWN_MINUTES} minutes before sending another, so nobody gets it twice.`,
      }, { status: 409 });
    }
  }

  const recipients = Object.fromEntries(await Promise.all(roles.map(async (role) => [role, await reachableUserIds(db, role)] as const))) as Record<BroadcastRole, string[]>;
  const total = roles.reduce((sum, role) => sum + recipients[role].length, 0);
  const confirmed = Number(raw.confirmRecipients);
  if (!Number.isFinite(confirmed) || Math.abs(confirmed - total) > 5) {
    return NextResponse.json({ ok: false, error: `The number of people changed (now ${total}). Refresh the counts and confirm again.`, total }, { status: 409 });
  }

  console.info("[broadcast] started", { id, by: auth.user.id, audience: raw.audience, total, title });
  const summary: Record<string, { people: number; delivered: number; failed: number; removed: number }> = {};
  for (const role of roles) {
    const parts = chunk(recipients[role], BROADCAST_CHUNK_SIZE);
    const tally = { people: recipients[role].length, delivered: 0, failed: 0, removed: 0 };
    for (let i = 0; i < parts.length; i += BROADCAST_PARALLEL_CHUNKS) {
      const results = await Promise.allSettled(parts.slice(i, i + BROADCAST_PARALLEL_CHUNKS).map((userIds) => sendPushSafe({
        userIds, role, title, body, url: landingUrl(role),
        data: { type: "broadcast", broadcast_id: id, sent_by: auth.user.id },
        notificationEventKey: broadcastEventKey(id, role),
      })));
      for (const r of results) {
        if (r.status !== "fulfilled") { tally.failed += 1; continue; }
        tally.delivered += Number(r.value.delivered ?? 0);
        tally.failed += Number(r.value.failed ?? 0);
        tally.removed += Number(r.value.removed ?? 0);
      }
    }
    summary[role] = tally;
  }
  console.info("[broadcast] finished", { id, summary });

  return NextResponse.json({ ok: true, id, summary }, { headers: NO_STORE });
}
