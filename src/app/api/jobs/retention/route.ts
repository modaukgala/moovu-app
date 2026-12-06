import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * Weekly (Sunday 02:30 SAST): clear records nothing reads any more, so these tables stop growing.
 * - Google Maps request log older than 30 days
 * - expired notification action buttons (older than 1 day past expiry)
 * - in-app notifications older than 90 days
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  const day = 86_400_000;
  const now = Date.now();
  const results = await Promise.all([
    supabaseAdmin.from("google_maps_request_log").delete({ count: "exact" }).lt("created_at", new Date(now - 30 * day).toISOString()),
    supabaseAdmin.from("notification_action_tokens").delete({ count: "exact" }).lt("expires_at", new Date(now - day).toISOString()),
    supabaseAdmin.from("app_notifications").delete({ count: "exact" }).lt("created_at", new Date(now - 90 * day).toISOString()),
  ]);
  const [maps, buttons, notifications] = results.map((r) => (r.error ? `error: ${r.error.message}` : r.count ?? 0));
  console.info("[retention] cleared", { maps, buttons, notifications });
  return NextResponse.json({ ok: results.every((r) => !r.error), maps, buttons, notifications });
}
