import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Admin: SOS alerts (open first), and marking them handled. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await auth.supabaseAdmin.from("support_reports")
    .select("id,trip_id,reporter_role,message,status,admin_note,created_at,resolved_at")
    .eq("category", "sos").gte("created_at", since).order("created_at", { ascending: false }).limit(100);
  if (error) return NextResponse.json({ ok: false, error: "Could not load SOS alerts." }, { status: 500, headers: NO_STORE });
  const alerts = (data ?? []).sort((a, b) => Number(a.status === "resolved") - Number(b.status === "resolved"));
  return NextResponse.json({ ok: true, alerts, open: alerts.filter((a) => a.status !== "resolved").length }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const body = (await req.json().catch(() => null)) as { id?: string; status?: string; note?: string } | null;
  const status = body?.status === "in_review" ? "in_review" : "resolved";
  if (!body?.id) return NextResponse.json({ ok: false, error: "Missing alert." }, { status: 400 });
  const { error } = await auth.supabaseAdmin.from("support_reports").update({
    status, admin_note: String(body.note ?? "").slice(0, 1000) || null,
    resolved_at: status === "resolved" ? new Date().toISOString() : null,
  }).eq("id", body.id).eq("category", "sos");
  if (error) return NextResponse.json({ ok: false, error: "Could not save." }, { status: 500, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
