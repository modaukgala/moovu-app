import { supabaseAdmin } from "@/lib/supabase/admin";
import { verifyReceiptLink } from "@/lib/receipts/receiptLink";

const esc = (v: unknown) => String(v ?? "--").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (n: number) => `R${n.toFixed(2)}`;
const zaDate = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Johannesburg" }) : "--";
const zaTime = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" }) : "--";
const rideType = (t: string | null) => (t === "xl" || t === "go_xl" ? "Go XL" : "MOOVU Go");

/** Printable receipt page (opened in the phone's browser so Save as PDF / Share work). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const tripId = url.searchParams.get("t") ?? "";
  if (!verifyReceiptLink(tripId, Number(url.searchParams.get("e")), url.searchParams.get("s") ?? "")) {
    return new Response("<p style='font-family:sans-serif;padding:24px'>This receipt link has expired. Open the receipt in the MOOVU app and tap Download PDF again.</p>", { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  const { data: trip } = await supabaseAdmin.from("trips")
    .select("id,status,rider_name,pickup_address,dropoff_address,payment_method,ride_type,distance_km,duration_min,actual_distance_km,actual_duration_min,fare_amount,final_fare,stop_waiting_fee,final_add_stop_increase,actual_fare_breakdown,created_at,completed_at,driver_id")
    .eq("id", tripId).maybeSingle();
  if (!trip) return new Response("Receipt not found.", { status: 404 });
  const { data: driver } = trip.driver_id
    ? await supabaseAdmin.from("drivers").select("first_name,last_name,vehicle_color,vehicle_make,vehicle_model,vehicle_registration").eq("id", trip.driver_id).maybeSingle()
    : { data: null };

  const total = Number(trip.final_fare ?? trip.fare_amount ?? 0);
  const bookingFee = Number((trip.actual_fare_breakdown as { bookingFee?: number } | null)?.bookingFee ?? 0);
  const extras = Number(trip.stop_waiting_fee ?? 0) + Number(trip.final_add_stop_increase ?? 0);
  const issued = trip.completed_at ?? trip.created_at;
  const receiptNo = `MV-${(issued ?? "").slice(0, 10).replace(/-/g, "")}-${trip.id.slice(0, 8).toUpperCase()}`;
  const paid = String(trip.payment_method ?? "").toLowerCase().includes("cash") ? "Cash" : "Online";
  const driverName = driver ? `${driver.first_name ?? ""} ${driver.last_name ? `${String(driver.last_name).trim()[0]}.` : ""}`.trim() : "--";
  const car = driver ? [driver.vehicle_color, driver.vehicle_make, driver.vehicle_model].filter(Boolean).join(" ") : "";
  const km = trip.actual_distance_km ?? trip.distance_km; const min = trip.actual_duration_min ?? trip.duration_min;
  const lines = bookingFee > 0 || extras > 0 ? `<div class="lines"><div><span>Ride fare</span><span>${money(Math.max(0, total - bookingFee - extras))}</span></div>${extras > 0 ? `<div><span>Stops &amp; waiting</span><span>${money(extras)}</span></div>` : ""}${bookingFee > 0 ? `<div><span>Booking fee</span><span>${money(bookingFee)}</span></div>` : ""}</div>` : "";

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MOOVU receipt ${receiptNo}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef2f6;font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#0f172a;padding:16px}
.card{max-width:440px;margin:0 auto;background:#fff;border:1px solid #e6ebf1;border-radius:22px;padding:20px}
.head{display:flex;align-items:center;gap:8px}.head img{width:40px;height:40px;border-radius:9px;object-fit:contain}.brand{font-size:22px;font-weight:700;color:#1f74c9}
h1{font-size:21px;margin:12px 0 2px}.name{font-size:16px;font-weight:600}.m{font-size:13px;color:#64748b}hr{border:0;border-top:1px solid #e8edf3;margin:12px 0}
.g{display:grid;gap:10px;margin-bottom:10px}.g3{grid-template-columns:repeat(3,1fr)}.g2{grid-template-columns:1fr 1fr}
.g span{display:block;font-size:12px;color:#64748b}.g b{display:block;font-size:14px;line-height:1.3}.g em{display:block;font-style:normal;font-size:12px;color:#64748b}
.tot{background:#f1f5fa;border:1px solid #e3e9f0;border-radius:16px;padding:12px 14px}.top{display:flex;justify-content:space-between;align-items:center}
.top span{font-size:13px;color:#475569}.top b{font-size:28px;color:#1f74c9}.lines{border-top:1px dashed #d5dde7;margin-top:8px;padding-top:6px;font-size:13px;color:#475569}.lines div{display:flex;justify-content:space-between;margin:2px 0}
p{font-size:12.5px;color:#64748b;line-height:1.5}.f{border-top:1px solid #e8edf3;padding-top:8px;text-align:center;font-size:11.5px;color:#94a3b8}
.hint{max-width:440px;margin:12px auto 0;text-align:center;font-size:13px;color:#475569}.btn{display:inline-block;margin-top:8px;background:#1f74c9;color:#fff;border:0;border-radius:14px;padding:12px 22px;font-weight:600;font-size:15px}
@media print{body{background:#fff;padding:0}.hint{display:none}.card{border:1px solid #ddd}}
</style></head><body>
<article class="card">
<div class="head"><img src="/logo.png" alt="MOOVU"><span class="brand">MOOVU</span></div>
<h1>Trip Receipt</h1><div class="name">${esc(trip.rider_name)}</div><div class="m">${trip.status === "completed" ? "Completed" : esc(trip.status)} · ${rideType(trip.ride_type)}</div><hr>
<div class="g g3"><div><span>Date</span><b>${zaDate(issued)}</b></div><div><span>Booked</span><b>${zaTime(trip.created_at)}</b></div><div><span>Payment</span><b>${paid}</b></div></div>
<div class="g g2"><div><span>From</span><b>${esc(trip.pickup_address)}</b></div><div><span>To</span><b>${esc(trip.dropoff_address)}</b></div></div>
<div class="g g2"><div><span>Driver</span><b>${esc(driverName)}</b>${car ? `<em>${esc(car)}</em>` : ""}</div><div><span>Car</span><b>${esc(driver?.vehicle_registration)}</b><em>${km != null ? `${Number(km).toFixed(1)} km` : "--"} · ${min != null ? `${Math.round(Number(min))} min` : "--"}</em></div></div>
<div class="tot"><div class="top"><span>Total paid</span><b>${money(total)}</b></div>${lines}</div>
<p>Thank you for riding with <strong>MOOVU</strong>. Need help with this trip? Message us on WhatsApp from the app.</p>
<div class="f">Receipt ${receiptNo}</div>
</article>
<div class="hint">To save as PDF: tap the button, then choose <b>Save to Files</b> (iPhone) or <b>Save as PDF</b> (Android).<br><button class="btn" onclick="window.print()">Save / print PDF</button></div>
<script>setTimeout(function(){try{window.print()}catch(e){}},600)</script>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" } });
}
