import { createHmac, timingSafeEqual } from "node:crypto";

const LINK_MINUTES = 30;

function secret() {
  const value = process.env.RECEIPT_LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!value) throw new Error("Receipt link secret is not configured.");
  return value;
}

const sign = (tripId: string, expires: number) =>
  createHmac("sha256", secret()).update(`receipt:${tripId}:${expires}`).digest("hex").slice(0, 32);

/** A short-lived link that opens one trip's printable receipt without signing in. */
export function receiptPrintPath(tripId: string, now = Date.now()) {
  const expires = Math.floor(now / 1000) + LINK_MINUTES * 60;
  return `/api/receipts/print?t=${encodeURIComponent(tripId)}&e=${expires}&s=${sign(tripId, expires)}`;
}

export function verifyReceiptLink(tripId: string, expires: number, signature: string, now = Date.now()) {
  if (!tripId || !Number.isFinite(expires) || expires * 1000 < now) return false;
  const expected = Buffer.from(sign(tripId, expires));
  const given = Buffer.from(String(signature));
  return expected.length === given.length && timingSafeEqual(expected, given);
}
