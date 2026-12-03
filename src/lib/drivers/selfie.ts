import type { SupabaseClient } from "@supabase/supabase-js";

export type SelfieState = "none" | "pending" | "approved" | "rejected";
type DocRow = { id: string; driver_id: string; file_path: string | null; file_url: string | null; review_status: string | null; status: string | null; rejection_reason: string | null; created_at: string | null; updated_at: string | null };

export function selfieStateOf(row: Pick<DocRow, "review_status" | "status"> | null | undefined): SelfieState {
  if (!row) return "none";
  const s = String(row.review_status ?? row.status ?? "").toLowerCase();
  if (s === "verified" || s === "approved") return "approved";
  if (s === "rejected") return "rejected";
  return "pending";
}

/** The driver's current selfie (profile_photo document), newest first. */
export async function latestSelfie(db: SupabaseClient, driverId: string) {
  const { data } = await db.from("driver_documents")
    .select("id,driver_id,file_path,file_url,review_status,status,rejection_reason,created_at,updated_at")
    .eq("driver_id", driverId)
    .or("document_type.eq.profile_photo,doc_type.eq.profile_photo")
    .order("updated_at", { ascending: false }).limit(1);
  const row = (data?.[0] ?? null) as DocRow | null;
  return { row, state: selfieStateOf(row) };
}
