import { NextResponse } from "next/server";
import { getAuthenticatedCustomer } from "@/lib/customer/server";
import { receiptPrintPath } from "@/lib/receipts/receiptLink";

/** Customer asks for a printable/saveable receipt link for one of their completed trips. */
export async function GET(req: Request) {
  const auth = await getAuthenticatedCustomer(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const tripId = String(new URL(req.url).searchParams.get("tripId") ?? "").trim();
  const { data: trip } = await auth.supabaseAdmin.from("trips").select("id,status")
    .eq("id", tripId).eq("customer_id", auth.customer.id).maybeSingle();
  if (!trip) return NextResponse.json({ ok: false, error: "Receipt not found." }, { status: 404 });
  if (trip.status !== "completed") return NextResponse.json({ ok: false, error: "Receipts are available once the trip is completed." }, { status: 400 });
  return NextResponse.json({ ok: true, path: receiptPrintPath(trip.id) }, { headers: { "Cache-Control": "private, no-store" } });
}
