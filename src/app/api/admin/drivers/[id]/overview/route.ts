import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { driverStage, missingItems, resolveDriverName, STAGE_LABEL } from "@/lib/admin/driverDirectory";
import { reviewCompletion } from "@/lib/drivers/phase6ReviewPresentation";
import type { Phase6Draft } from "@/lib/drivers/phase6Policy";
import { latestSelfie, selfieStateOf } from "@/lib/drivers/selfie";
import { carPictureUrl } from "@/lib/vehicles/carPictures";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** One driver, read from the new application process only (old onboarding scores are not used). */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  const db = auth.supabaseAdmin;
  const { id } = await ctx.params;

  const { data: d, error } = await db.from("drivers")
    .select("id,first_name,last_name,phone,email,status,verification_status,online,busy,last_seen,created_at,is_deleted,vehicle_make,vehicle_model,vehicle_registration,vehicle_color,vehicle_year,seating_capacity")
    .eq("id", id).maybeSingle();
  if (error) return NextResponse.json({ ok: false, error: "Driver is unavailable right now." }, { status: 503, headers: NO_STORE });
  if (!d) return NextResponse.json({ ok: false, error: "Driver not found." }, { status: 404, headers: NO_STORE });

  const since30 = new Date(Date.now() - 30 * 86400_000).toISOString();
  const [appRes, profileRes, accountRes, ratingRes, tripsRes, recentRes, payoutRes, docsRes] = await Promise.all([
    db.from("phase6_applications").select("id,status,draft,cycle,updated_at").eq("driver_id", id).order("cycle", { ascending: false }).limit(1).maybeSingle(),
    db.from("driver_profiles").select("first_name,last_name,phone").eq("driver_id", id).maybeSingle(),
    db.from("driver_accounts").select("user_id").eq("driver_id", id).maybeSingle(),
    db.from("trip_ratings").select("rating,reviewee_role").eq("driver_id", id).limit(500),
    db.from("trips").select("id", { count: "exact", head: true }).eq("driver_id", id).eq("status", "completed"),
    db.from("trips").select("driver_net_earnings,completed_at").eq("driver_id", id).eq("status", "completed").gte("completed_at", since30).limit(2000),
    db.from("driver_payout_accounts").select("payshap_id,bank_name,account_number").eq("driver_id", id).maybeSingle(),
    db.from("driver_documents").select("id,document_type,doc_type,review_status,status,file_path,created_at").eq("driver_id", id).order("created_at", { ascending: false }).limit(60),
  ]);

  const app = appRes.data as { id: string; status: string; draft: Phase6Draft; cycle: number; updated_at: string } | null;
  let completion: { received: number; total: number } | null = null;
  if (app) {
    const { data: uploads } = await db.from("phase6_uploads").select("id,section,state,source,width,height,bytes,created_at").eq("application_id", app.id).eq("state", "VALIDATED");
    const c = reviewCompletion(app.draft ?? ({} as Phase6Draft), (uploads ?? []) as never);
    completion = { received: c.received, total: c.total };
  }
  const stage = d.is_deleted ? "deactivated" : driverStage({ status: d.status, verification_status: d.verification_status, applicationStatus: app?.status ?? null, draft: app?.draft ?? null });
  const name = resolveDriverName({ ...d, draft: app?.draft ?? null, profile: profileRes.data ?? null }).name;

  const ratings = (ratingRes.data ?? []).filter(r => (r.reviewee_role ?? "driver") === "driver").map(r => Number(r.rating)).filter(n => n >= 1 && n <= 5);
  const selfieResult = await latestSelfie(db, id).catch(() => null);
  const selfie = selfieResult?.row ?? null;
  let selfieUrl: string | null = null;
  if (selfie?.file_path) {
    const signed = await db.storage.from("driver-docs").createSignedUrl(String(selfie.file_path), 600);
    selfieUrl = signed.data?.signedUrl ?? null;
  }
  const carUrl = await carPictureUrl(db, { make: d.vehicle_make, model: d.vehicle_model, color: d.vehicle_color, year: d.vehicle_year }).catch(() => null);
  const payout = payoutRes.data;
  const docLabel = (t: string) => t.replace(/_/g, " ").replace(/^\w/, c => c.toUpperCase());

  return NextResponse.json({
    ok: true,
    driver: {
      id: d.id, name, phone: d.phone || profileRes.data?.phone || String(app?.draft?.personal?.phone ?? "") || null, email: d.email,
      stage, stageLabel: STAGE_LABEL[stage], removed: Boolean(d.is_deleted), operating: d.status,
      online: Boolean(d.online), busy: Boolean(d.busy), lastSeen: d.last_seen, joined: d.created_at,
      linked: Boolean(accountRes.data?.user_id),
      car: { make: d.vehicle_make, model: d.vehicle_model, color: d.vehicle_color, registration: d.vehicle_registration, year: d.vehicle_year, seats: d.seating_capacity, pictureUrl: carUrl },
      selfie: { state: selfieResult?.state ?? selfieStateOf(selfie), url: selfieUrl },
      rating: ratings.length ? { average: Math.round(ratings.reduce((a, b) => a + b, 0) / ratings.length * 10) / 10, count: ratings.length } : null,
      trips: { completed: tripsRes.count ?? 0, last30: (recentRes.data ?? []).length, earned30: Math.round((recentRes.data ?? []).reduce((s, t) => s + Number(t.driver_net_earnings ?? 0), 0)) },
      payout: payout ? (payout.payshap_id ? `PayShap ${payout.payshap_id}` : `${payout.bank_name ?? "Bank"} ····${String(payout.account_number ?? "").slice(-4)}`) : null,
    },
    application: app ? {
      id: app.id, status: app.status, cycle: app.cycle, updatedAt: app.updated_at, completion,
      missing: ["draft", "not_started", "corrections"].includes(stage) ? missingItems(app.draft) : [],
    } : null,
    // Only shown for drivers who joined before the new application process.
    earlierDocuments: app ? [] : (docsRes.data ?? []).map(doc => ({
      id: doc.id, label: docLabel(String(doc.document_type ?? doc.doc_type ?? "document")),
      status: String(doc.review_status ?? doc.status ?? "uploaded"), path: doc.file_path, uploadedAt: doc.created_at,
    })),
  }, { headers: NO_STORE });
}
