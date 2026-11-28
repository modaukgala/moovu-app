import webpush from "web-push";
import { createClient } from "@supabase/supabase-js";
import type { Message, Messaging } from "firebase-admin/messaging";
import { retryOfferPush, firebaseRetryAfterMs } from "@/lib/notifications/fcmRetry";
import { supabaseAdmin as offerDatabase } from "@/lib/supabase/admin";
import { deviceFailure, type OfferDeviceJob, type DeviceDeliveryResult } from "@/lib/dispatch/deviceDelivery";
import type { PushRole } from "@/lib/push-auth";
import { getFirebaseAdminMessaging } from "@/lib/firebase/admin";
import { createNativeNotificationActionToken } from "@/lib/native-notification-actions";
import {
  buildNotificationRoutingData,
  resolveNotificationTarget,
} from "@/lib/notifications/deepLinkRouting";

const MOOVU_NOTIFICATION_SOUND = "moovu_premium_alert";
const MOOVU_TRIP_OFFER_SOUND = "moovu_trip_offer_buzz";
const MOOVU_IOS_TRIP_OFFER_SOUND = "moovu_trip_offer_buzz.wav";
const MOOVU_ANDROID_CHANNEL_ID = "moovu_premium_v1";
const MOOVU_ANDROID_TRIP_OFFER_CHANNEL_ID = "moovu_trip_offers_v2";
const MOOVU_IOS_TRIP_OFFER_CATEGORY = "MOOVU_TRIP_OFFER";
const MOOVU_IOS_CHAT_REPLY_CATEGORY = "MOOVU_CHAT_REPLY";

/** One claimed device job, one provider submission. Retry scheduling belongs to PostgreSQL. */
export async function sendOfferDevice(job: OfferDeviceJob): Promise<DeviceDeliveryResult> {
  const { data: offer, error } = await offerDatabase.from("driver_trip_offers")
    .select("id,trip_id,driver_id,accept_deadline_at,trips!inner(status,driver_id,pickup_address,dropoff_address)")
    .eq("id", job.offer_id).in("status", ["pending", "shown"])
    .gt("accept_deadline_at", new Date().toISOString()).in("trips.status", ["requested", "offered"])
    .is("trips.driver_id", null).maybeSingle();
  if (error) return { state: "PENDING", code: "OFFER_LOOKUP_UNAVAILABLE", retrySeconds: 10 };
  if (!offer) return { state: "CANCELLED", code: "OFFER_UNAVAILABLE" };
  const { data: account, error: accountError } = await offerDatabase.from("driver_accounts")
    .select("user_id").eq("driver_id", offer.driver_id).eq("user_id", job.user_id).maybeSingle();
  if (accountError) return { state: "PENDING", code: "ACCOUNT_LOOKUP_UNAVAILABLE", retrySeconds: 10 };
  if (!account) return { state: "CANCELLED", code: "ACCOUNT_CHANGED" };
  const trip = (Array.isArray(offer.trips) ? offer.trips[0] : offer.trips) as {
    pickup_address?: string; dropoff_address?: string;
  };
  const title = "New trip nearby";
  const body = `Pickup at ${trip?.pickup_address ?? "pickup"} to ${trip?.dropoff_address ?? "destination"}.`;
  const url = `/driver?offerTripId=${offer.trip_id}`;
  const sourceData: PushData = { nativeActionType: "trip_offer", tripId: offer.trip_id,
    driverId: offer.driver_id, offerId: offer.id, offerExpiresAt: offer.accept_deadline_at };
  try {
    if (job.transport === "web") {
      const { data: subscription, error: lookupError } = await offerDatabase.from("push_subscriptions")
        .select("subscription").eq("id", job.device_ref).eq("user_id", job.user_id).eq("role", "driver").maybeSingle();
      if (lookupError) return { state: "PENDING", code: "DEVICE_LOOKUP_UNAVAILABLE", retrySeconds: 10 };
      if (!subscription) return { state: "UNAVAILABLE", code: "DEVICE_UNREGISTERED" };
      ensureVapidConfigured();
      await webpush.sendNotification(subscription.subscription as webpush.PushSubscription, JSON.stringify({ title, body, url,
        tag: `offer-${offer.trip_id}`, data: { ...sourceData, url, role: "driver" } }), {
        TTL: Math.max(0, Math.floor((Date.parse(job.expires_at) - Date.now()) / 1000)), urgency: "high",
      });
      return { state: "ACCEPTED" };
    }
    const supabase = getSupabaseAdmin();
    const { data: row, error: tokenError } = await supabase.from("fcm_tokens")
      .select("id,user_id,role,token,platform,app_type,enabled").eq("id", job.device_ref)
      .eq("user_id", job.user_id).eq("role", "driver").eq("enabled", true).maybeSingle();
    if (tokenError) return { state: "PENDING", code: "DEVICE_LOOKUP_UNAVAILABLE", retrySeconds: 10 };
    if (!row) return { state: "UNAVAILABLE", code: "DEVICE_UNREGISTERED" };
    if (row.app_type && !["android_driver", "ios_driver", "web_driver"].includes(row.app_type)) {
      return { state: "CANCELLED", code: "DEVICE_ROLE_MISMATCH" };
    }
    if (isLegacyApnsDeviceToken(row)) {
      await supabase.from("fcm_tokens").update({ enabled: false, updated_at: new Date().toISOString() })
        .eq("id", row.id).eq("user_id", job.user_id);
      return { state: "INVALID", code: "APNS_TOKEN_NOT_FCM" };
    }
    const messaging = getFirebaseAdminMessaging();
    if (!messaging) return { state: "FAILED", code: "FIREBASE_NOT_CONFIGURED" };
    const routing = stringData(sourceData, { title, body, url, role: "driver" });
    const data = isAndroidNativeToken(row) || isIosNativeToken(row)
      ? await withNativeActionData({ supabase, row, data: routing }) : routing;
    const sounds = pushSoundNames(sourceData);
    await messaging.send(buildVisibleFirebaseMessage({ token: row.token, title, body, data, url,
      webLink: absoluteRoleAppUrl(url, "driver"), androidSound: sounds.androidSound,
      androidChannelId: sounds.androidChannelId, sourceData }));
    return { state: "ACCEPTED" };
  } catch (failure) {
    let code = getFirebaseErrorCode(failure);
    if (job.transport === "web" && typeof failure === "object" && failure !== null && "statusCode" in failure) {
      code = `web/${String(failure.statusCode)}`;
    }
    const hint = firebaseRetryAfterMs(failure);
    const result = deviceFailure(code || "PROVIDER_RESULT_UNCERTAIN", job.attempts,
      Number.isFinite(hint) ? Math.min(3600, Math.ceil(hint / 1000)) : 3600);
    if (result.state === "INVALID" && job.transport === "fcm") {
      await offerDatabase.from("fcm_tokens").update({ enabled: false, updated_at: new Date().toISOString() })
        .eq("id", job.device_ref).eq("user_id", job.user_id).eq("role", "driver");
    }
    return result;
  }
}

type SendPushParams = {
  userIds?: string[];
  role?: PushRole;
  title: string;
  body: string;
  url?: string;
  data?: PushData;
  notificationEventKey?: string;
};

type PushFailure = {
  subscriptionId: string;
  reason: string;
};

type PushData = Record<string, string | number | boolean | null | undefined>;

async function sendFirebaseMessage(messaging: Messaging, message: Message, data?: PushData) {
  const expiresAtMs = Date.parse(String(data?.offerExpiresAt ?? ""));
  if (!isTripOfferData(data) || !Number.isFinite(expiresAtMs)) return messaging.send(message);
  return retryOfferPush(() => messaging.send(message), {
    expiresAtMs,
    onRetry: (code, attempt) => console.info("[fcm] offer transient rejection", { code, attempt }),
  });
}

type TokenMetadataOverride = {
  platform?: string | null;
  appType?: string | null;
  role?: PushRole | null;
};

type SendPushPayload = {
  title: string;
  body: string;
  url?: string;
  data?: PushData;
};

type PushDatabase = {
  public: {
    Tables: {
      fcm_tokens: {
        Row: {
          id: string;
          user_id: string | null;
          role: PushRole | null;
          token: string;
          platform?: string | null;
          app_type?: string | null;
          device_id?: string | null;
          enabled?: boolean | null;
          updated_at?: string | null;
          last_used_at?: string | null;
          last_seen_at?: string | null;
          created_at?: string | null;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      app_notifications: {
        Row: Record<string, unknown>;
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      push_subscriptions: {
        Row: {
          id: string;
          user_id: string | null;
          role: PushRole | null;
          endpoint: string;
          subscription: unknown;
        };
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
      notification_action_tokens: {
        Row: Record<string, unknown>;
        Insert: Record<string, unknown>;
        Update: Record<string, unknown>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
};

type AdminSupabaseClient = ReturnType<typeof createClient<PushDatabase>>;

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function getPushErrorDetails(error: unknown) {
  const record = typeof error === "object" && error !== null
    ? (error as Record<string, unknown>)
    : {};
  const statusCode =
    typeof record.statusCode === "number" ? record.statusCode : undefined;
  const body = typeof record.body === "string" ? record.body : null;
  const message = getErrorMessage(error);

  return {
    statusCode,
    reason: body || message || `Push failed with status ${String(statusCode || "unknown")}`,
  };
}

function getFirebaseErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null) return "";
  const record = error as Record<string, unknown>;
  return typeof record.code === "string" ? record.code : "";
}

function isInvalidFirebaseTokenError(error: unknown) {
  const code = getFirebaseErrorCode(error);
  const reason = getErrorMessage(error);
  return (
    code === "messaging/registration-token-not-registered" ||
    code === "messaging/invalid-registration-token" ||
    code === "messaging/invalid-argument" && reason.toLowerCase().includes("registration token") ||
    reason.includes("registration-token-not-registered") ||
    reason.includes("invalid-registration-token") ||
    reason.includes("Requested entity was not found.")
  );
}

function getSiteOrigin() {
  const configured =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "") ||
    "https://moovurides.co.za";

  return configured.startsWith("http") ? configured : `https://${configured}`;
}

function getRoleSiteOrigin(role: PushRole | null | undefined) {
  if (role === "driver") {
    const configured = process.env.NEXT_PUBLIC_DRIVER_SITE_URL || "https://driver.moovurides.co.za";
    return configured.startsWith("http") ? configured : `https://${configured}`;
  }

  if (role === "admin") {
    const configured = process.env.NEXT_PUBLIC_ADMIN_SITE_URL || "https://admin.moovurides.co.za";
    return configured.startsWith("http") ? configured : `https://${configured}`;
  }

  return getSiteOrigin();
}

function absoluteAppUrl(pathOrUrl: string | undefined) {
  try {
    return new URL(pathOrUrl || "/", getSiteOrigin()).href;
  } catch {
    return new URL("/", getSiteOrigin()).href;
  }
}

function absoluteRoleAppUrl(pathOrUrl: string | undefined, role: PushRole | null | undefined) {
  try {
    const url = new URL(pathOrUrl || "/", getRoleSiteOrigin(role));
    if (role === "driver" && url.hostname === "moovurides.co.za") {
      url.hostname = "driver.moovurides.co.za";
    }
    if (role === "admin" && url.hostname === "moovurides.co.za") {
      url.hostname = "admin.moovurides.co.za";
    }
    return url.href;
  } catch {
    return new URL("/", getRoleSiteOrigin(role)).href;
  }
}

function stringData(data: PushData | undefined, fallback: Record<string, string>) {
  const result: Record<string, string> = { ...fallback };

  for (const [key, value] of Object.entries(data ?? {})) {
    if (value === undefined || value === null) continue;
    result[key] = String(value);
  }

  return result;
}

function isAndroidNativeToken(row: { platform?: string | null; app_type?: string | null }) {
  const platform = String(row.platform ?? "").toLowerCase();
  const appType = String(row.app_type ?? "").toLowerCase();
  return platform === "android" || appType.includes("android");
}

function isIosNativeToken(row: { platform?: string | null; app_type?: string | null }) {
  const platform = String(row.platform ?? "").toLowerCase();
  const appType = String(row.app_type ?? "").toLowerCase();
  return platform === "ios" || appType.includes("ios");
}

function isLegacyApnsDeviceToken(row: { token: string; platform?: string | null; app_type?: string | null }) {
  return isIosNativeToken(row) && /^[a-f0-9]{64}$/i.test(String(row.token).trim());
}

function isTripOfferData(data: PushData | undefined) {
  return String(data?.nativeActionType ?? "").toLowerCase() === "trip_offer";
}

function pushSoundNames(data: PushData | undefined) {
  const tripOffer = isTripOfferData(data);
  return {
    androidSound: tripOffer ? MOOVU_TRIP_OFFER_SOUND : MOOVU_NOTIFICATION_SOUND,
    androidChannelId: tripOffer ? MOOVU_ANDROID_TRIP_OFFER_CHANNEL_ID : MOOVU_ANDROID_CHANNEL_ID,
  };
}

function apnsOptions(title: string, body: string, data?: PushData) {
  const tripOffer = isTripOfferData(data);
  const chatReply = String(data?.nativeActionType ?? "").toLowerCase() === "chat_reply";
  const requestedBadge = Number(data?.iosBadgeCount);
  const badge = Number.isInteger(requestedBadge) && requestedBadge >= 0
    ? requestedBadge
    : null;
  return {
    headers: {
      "apns-priority": "10",
      "apns-push-type": "alert",
    },
    payload: {
      aps: {
        alert: {
          title,
          body,
        },
        sound: tripOffer ? MOOVU_IOS_TRIP_OFFER_SOUND : "default",
        ...(badge !== null ? { badge } : {}),
        ...(tripOffer ? { category: MOOVU_IOS_TRIP_OFFER_CATEGORY, "interruption-level": "time-sensitive" } : {}),
        ...(chatReply ? { category: MOOVU_IOS_CHAT_REPLY_CATEGORY } : {}),
      },
    },
    fcmOptions: {
      analyticsLabel: "moovu_push",
    },
  } as const;
}

function buildVisibleFirebaseMessage(params: {
  token: string;
  title: string;
  body: string;
  data: Record<string, string>;
  url: string;
  webLink: string;
  androidSound: string;
  androidChannelId: string;
  sourceData?: PushData;
}): Message {
  const expiry = Date.parse(String(params.sourceData?.offerExpiresAt ?? ""));
  const boundedOffer = isTripOfferData(params.sourceData) && Number.isFinite(expiry);
  const collapseKey = `offer-${String(params.sourceData?.tripId ?? "")}`.slice(0, 64);
  const apns = apnsOptions(params.title, params.body, params.sourceData ?? params.data);
  return {
    token: params.token,
    notification: {
      title: params.title,
      body: params.body,
    },
    data: params.data,
    android: {
      priority: "high",
      ...(boundedOffer ? { ttl: Math.max(0, expiry - Date.now()) } : {}),
      notification: {
        title: params.title,
        body: params.body,
        icon: "ic_launcher",
        sound: params.androidSound,
        channelId: params.androidChannelId,
        // No clickAction: Android then opens the app's main screen on tap. The old
        // "FCM_PLUGIN_ACTIVITY" only existed in the customer build, so tapping a
        // driver notification did nothing.
        ...(boundedOffer ? { tag: collapseKey } : {}),
      },
    },
    apns: { ...apns, headers: { ...apns.headers, ...(boundedOffer ? {
      "apns-expiration": String(Math.floor(expiry / 1000)), "apns-collapse-id": collapseKey,
    } : {}) } },
    webpush: {
      ...(boundedOffer ? { headers: { TTL: String(Math.max(0, Math.floor((expiry - Date.now()) / 1000))) } } : {}),
      notification: {
        title: params.title,
        body: params.body,
        icon: absoluteAppUrl("/icon-192.png"),
        badge: absoluteAppUrl("/icon-192.png"),
        ...(boundedOffer ? { tag: collapseKey } : {}),
        data: {
          url: params.url,
        },
      },
      fcmOptions: {
        link: params.webLink,
      },
    },
  };
}

async function withNativeActionData(params: {
  supabase: AdminSupabaseClient;
  row: { user_id: string | null; role: PushRole | null };
  data: Record<string, string>;
}) {
  const actionType = params.data.nativeActionType;
  const tripId = params.data.tripId;

  if (
    !params.row.user_id ||
    !params.row.role ||
    !tripId ||
    (actionType !== "trip_offer" && actionType !== "chat_reply")
  ) {
    return params.data;
  }

  const token = await createNativeNotificationActionToken({
    supabase: params.supabase,
    userId: params.row.user_id,
    role: params.row.role,
    actionType,
    tripId,
    metadata: {
      title: params.data.title,
      body: params.data.body,
      url: params.data.url,
    },
  });

  if (!token) return params.data;

  return {
    ...params.data,
    nativeActionToken: token,
    nativeActionApiUrl: absoluteAppUrl("/api/notifications/native-action"),
    nativeClickUrl: absoluteRoleAppUrl(params.data.url || "/", params.row.role),
    nativeSound: params.data.nativeActionType === "trip_offer"
      ? MOOVU_TRIP_OFFER_SOUND
      : MOOVU_NOTIFICATION_SOUND,
    androidChannelId: params.data.nativeActionType === "trip_offer"
      ? MOOVU_ANDROID_TRIP_OFFER_CHANNEL_ID
      : MOOVU_ANDROID_CHANNEL_ID,
    iosCategory: params.data.nativeActionType === "trip_offer"
      ? MOOVU_IOS_TRIP_OFFER_CATEGORY
      : params.data.nativeActionType === "chat_reply"
        ? MOOVU_IOS_CHAT_REPLY_CATEGORY
        : "",
  };
}

function getSupabaseAdmin(): AdminSupabaseClient {
  return createClient<PushDatabase>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

function tokenTargetKind(row: {
  platform?: string | null;
  app_type?: string | null;
  role?: PushRole | null;
  token: string;
}) {
  if (isLegacyApnsDeviceToken(row)) return "ios_apns_legacy";
  if (isIosNativeToken(row)) return "ios_fcm";
  if (isAndroidNativeToken(row)) return "android_fcm";
  const appType = String(row.app_type ?? "").toLowerCase();
  if (appType.includes("web") || String(row.platform ?? "").toLowerCase() === "web") return "web_fcm";
  return "unknown_fcm";
}

function tokenTargetCounts(rows: Array<{
  token: string;
  platform?: string | null;
  app_type?: string | null;
  role?: PushRole | null;
}>) {
  return rows.reduce(
    (acc, row) => {
      const kind = tokenTargetKind(row);
      if (kind === "ios_fcm") acc.ios += 1;
      else if (kind === "ios_apns_legacy") acc.iosLegacyApns += 1;
      else if (kind === "android_fcm") acc.android += 1;
      else if (kind === "web_fcm") acc.web += 1;
      else acc.unknown += 1;
      return acc;
    },
    { android: 0, ios: 0, iosLegacyApns: 0, web: 0, unknown: 0 },
  );
}

function sortTokenRows<T extends {
  updated_at?: string | null;
  last_seen_at?: string | null;
  last_used_at?: string | null;
  created_at?: string | null;
}>(rows: T[]) {
  const score = (value?: string | null) => {
    const ms = value ? new Date(value).getTime() : 0;
    return Number.isFinite(ms) ? ms : 0;
  };

  return [...rows].sort((a, b) => {
    return (
      score(b.updated_at) - score(a.updated_at) ||
      score(b.last_seen_at) - score(a.last_seen_at) ||
      score(b.last_used_at) - score(a.last_used_at) ||
      score(b.created_at) - score(a.created_at)
    );
  });
}

function dedupeActiveTokens(rows: PushDatabase["public"]["Tables"]["fcm_tokens"]["Row"][]) {
  const sorted = sortTokenRows(rows);
  const kept: PushDatabase["public"]["Tables"]["fcm_tokens"]["Row"][] = [];
  const seenDeviceSlots = new Set<string>();
  const seenTokens = new Set<string>();

  for (const row of sorted) {
    const token = String(row.token ?? "").trim();
    if (!token || seenTokens.has(token)) continue;

    const userId = String(row.user_id ?? "");
    const role = String(row.role ?? "");
    const appType = String(row.app_type ?? "");
    const deviceId = String(row.device_id ?? "").trim();
    const deviceSlot = deviceId ? `${userId}|${role}|${appType}|${deviceId}` : null;

    if (deviceSlot && seenDeviceSlots.has(deviceSlot)) {
      continue;
    }

    kept.push(row);
    seenTokens.add(token);
    if (deviceSlot) seenDeviceSlots.add(deviceSlot);
  }

  return kept;
}

function isMissingTableError(error: { message?: string; code?: string } | null | undefined) {
  const message = error?.message?.toLowerCase() || "";
  return (
    error?.code === "PGRST205" ||
    message.includes("could not find the table") ||
    message.includes("relation") && message.includes("does not exist")
  );
}

function isMissingFcmTokenColumnError(error: { message?: string; code?: string } | null | undefined) {
  const message = error?.message?.toLowerCase() || "";
  return error?.code === "42703" || (message.includes("column") && message.includes("fcm_tokens"));
}

async function recordNotificationHistory(params: {
  supabase: AdminSupabaseClient;
  userIds: string[];
  role?: PushRole;
  title: string;
  body: string;
  url?: string;
  data?: PushData;
  deliveryStatus: "queued" | "sent" | "failed" | "no_tokens";
  errorMessage?: string | null;
  eventKey?: string;
}) {
  const uniqueUserIds = Array.from(new Set(params.userIds.filter(Boolean)));
  if (uniqueUserIds.length === 0) return;

  const now = new Date().toISOString();
  const rows = uniqueUserIds.map((userId) => ({
    user_id: userId,
    role: params.role ?? null,
    title: params.title,
    body: params.body,
    url: params.url ?? "/",
    data: params.data ?? {},
    delivery_status: params.deliveryStatus,
    error_message: params.errorMessage ?? null,
    created_at: now,
    updated_at: now,
    event_key: params.eventKey ?? null,
  }));

  const query = params.eventKey
    ? params.supabase.from("app_notifications").upsert(rows, { onConflict: "user_id,event_key" })
    : params.supabase.from("app_notifications").insert(rows);
  const { error } = await query;
  if (error) {
    const reason = error.message;
    if (isMissingTableError(error)) {
      console.error("[notifications] app_notifications table missing. Run docs/notification-polish-migration.sql.", {
        reason,
      });
      return;
    }

    console.error("[notifications] failed to record notification history", { reason });
  }
}

function ensureVapidConfigured() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";
  const privateKey = process.env.VAPID_PRIVATE_KEY || "";
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@moovurides.co.za";

  if (!publicKey || !privateKey) {
    throw new Error("VAPID keys are missing.");
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
}

async function sendFcmToTargets(params: SendPushParams) {
  const messaging = getFirebaseAdminMessaging();
  if (!messaging) {
    console.error("[fcm] Firebase Admin is not configured. Missing FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, or FIREBASE_PRIVATE_KEY.");
    return { delivered: 0, removed: 0, failed: 0, failures: [] as PushFailure[] };
  }

  const supabase = getSupabaseAdmin();

  let query = supabase
    .from("fcm_tokens")
    .select("id,user_id,role,token,platform,app_type,device_id,enabled,updated_at,last_used_at,last_seen_at,created_at")
    .eq("is_active", true)
    .eq("enabled", true);

  if (params.userIds && params.userIds.length > 0) {
    query = query.in("user_id", params.userIds);
  }

  if (params.role) {
    query = query.eq("role", params.role);
  }

  let { data: tokens, error } = await query;
  if (error && isMissingFcmTokenColumnError(error)) {
    let fallbackQuery = supabase
      .from("fcm_tokens")
      .select("id,user_id,role,token,platform,app_type")
      .eq("is_active", true);

    if (params.userIds && params.userIds.length > 0) {
      fallbackQuery = fallbackQuery.in("user_id", params.userIds);
    }

    if (params.role) {
      fallbackQuery = fallbackQuery.eq("role", params.role);
    }

    const fallbackResult = await fallbackQuery;
    tokens = fallbackResult.data as typeof tokens;
    error = fallbackResult.error;
  }

  if (error) {
    console.error("[fcm] token lookup failed", { error: error.message });
    return { delivered: 0, removed: 0, failed: 0, failures: [] as PushFailure[] };
  }

  if (!tokens || tokens.length === 0) {
    if (params.userIds && params.userIds.length > 0) {
      await recordNotificationHistory({
        supabase,
        userIds: params.userIds,
        role: params.role,
        title: params.title,
        body: params.body,
        url: params.url,
        data: params.data,
        deliveryStatus: "no_tokens",
        errorMessage: "No active FCM tokens found for target.",
        eventKey: params.notificationEventKey,
      });
    }

    return { delivered: 0, removed: 0, failed: 0, failures: [] as PushFailure[] };
  }

  const targetRows = dedupeActiveTokens(tokens);
  const platformCounts = tokenTargetCounts(targetRows);
  const targetSummary = targetRows.reduce<Record<string, number>>((acc, row) => {
    const key = `${tokenTargetKind(row)}:${String(row.app_type ?? "unknown")}`;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  console.info("[push] target lookup", {
    role: params.role ?? null,
    requestedUsers: params.userIds?.length ?? 0,
    tokenCount: targetRows.length,
    androidTokenCount: platformCounts.android,
    iosTokenCount: platformCounts.ios,
    iosLegacyApnsTokenCount: platformCounts.iosLegacyApns,
    webTokenCount: platformCounts.web,
    unknownTokenCount: platformCounts.unknown,
    targets: targetRows.map((row) => ({
      platform: row.platform,
      appType: row.app_type,
      role: row.role,
      kind: tokenTargetKind(row),
      deviceId: row.device_id ?? null,
    })),
    summary: targetSummary,
  });

  let delivered = 0;
  let removed = 0;
  let failed = 0;
  const failures: PushFailure[] = [];

  for (const row of targetRows) {
    const androidNativeToken = isAndroidNativeToken(row);
    const iosNativeToken = isIosNativeToken(row);
    const { androidSound, androidChannelId } = pushSoundNames(params.data);
    const tokenKind = tokenTargetKind(row);

    try {
      const routingData = buildNotificationRoutingData({
        role: params.role,
        title: params.title,
        url: params.url || "/",
        data: params.data,
      });
      const relativeUrl = resolveNotificationTarget(
        routingData,
        params.role ?? row.role ?? "customer",
      );
      routingData.url = relativeUrl;
      const clickUrl = absoluteRoleAppUrl(relativeUrl, params.role ?? row.role);
      const baseData = stringData(routingData, {
        title: params.title,
        body: params.body,
        url: relativeUrl,
        role: params.role || String(row.role || ""),
      });

      if (iosNativeToken && isLegacyApnsDeviceToken(row)) {
        console.warn("[push] legacy APNs token skipped and deactivated; iOS must register a Firebase FCM token", {
          tokenId: row.id,
          userId: row.user_id,
          role: row.role,
          platform: row.platform,
          appType: row.app_type,
          kind: tokenKind,
          tokenLength: String(row.token).trim().length,
        });
        await supabase
          .from("fcm_tokens")
          .update({
            is_active: false,
            enabled: false,
            updated_at: new Date().toISOString(),
          })
          .eq("id", row.id);
        removed += 1;
        continue;
      }

      const data = androidNativeToken || iosNativeToken
        ? await withNativeActionData({
            supabase,
            row,
            data: baseData,
          })
        : baseData;
      const useNativeAndroidActions = androidNativeToken && !!data.nativeActionToken;
      const apns = apnsOptions(params.title, params.body, data);

      console.info("[fcm] sending token", {
        tokenId: row.id,
        userId: row.user_id,
        role: row.role,
        platform: row.platform,
        appType: row.app_type,
        kind: tokenKind,
        iosVisibleAlert: iosNativeToken,
        androidNativeToken,
        usesTopLevelNotification: true,
        apnsPriority: iosNativeToken ? apns.headers["apns-priority"] : null,
        apnsPushType: iosNativeToken ? apns.headers["apns-push-type"] : null,
        apnsSound: iosNativeToken ? apns.payload.aps.sound : null,
      });

      const responseId = await sendFirebaseMessage(messaging, buildVisibleFirebaseMessage({
        token: String(row.token),
        title: params.title,
        body: params.body,
        data,
        url: relativeUrl,
        webLink: clickUrl,
        androidSound,
        androidChannelId,
        sourceData: params.data,
      }), params.data);
      delivered += 1;
      console.info("[fcm] send ok", {
        tokenId: row.id,
        userId: row.user_id,
        role: row.role,
        platform: row.platform,
        appType: row.app_type,
        kind: tokenKind,
        responseId,
        usedTopLevelNotification: true,
        apnsAlertSent: iosNativeToken,
        apnsPriority: iosNativeToken ? apns.headers["apns-priority"] : null,
        apnsPushType: iosNativeToken ? apns.headers["apns-push-type"] : null,
        apnsSound: iosNativeToken ? apns.payload.aps.sound : null,
        nativeActionsAvailableInForeground: useNativeAndroidActions,
      });
      await supabase
        .from("fcm_tokens")
        .update({ last_used_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", row.id);
    } catch (error: unknown) {
      const reason = getErrorMessage(error);
      const code = getFirebaseErrorCode(error);
      failed += 1;
      failures.push({ subscriptionId: String(row.id), reason });
      console.error("[fcm] send failed", {
        tokenId: row.id,
        userId: row.user_id,
        role: row.role,
        platform: row.platform,
        appType: row.app_type,
        kind: tokenKind,
        code,
        firebaseErrorCode: code || null,
        reason,
      });

      if (isInvalidFirebaseTokenError(error)) {
        await supabase
          .from("fcm_tokens")
          .update({ is_active: false, enabled: false, updated_at: new Date().toISOString() })
          .eq("id", row.id);
        console.warn("[push] token deactivated", {
          tokenId: row.id,
          userId: row.user_id,
          role: row.role,
          appType: row.app_type,
          kind: tokenKind,
          code,
          reason,
        });
        removed += 1;
      }
    }
  }

  const userIds = Array.from(new Set(targetRows.map((row) => String(row.user_id)).filter(Boolean)));
  await recordNotificationHistory({
    supabase,
    userIds,
    role: params.role,
    title: params.title,
    body: params.body,
    url: params.url,
    data: params.data,
    deliveryStatus: delivered > 0 ? "sent" : "failed",
    errorMessage: failures[0]?.reason ?? null,
    eventKey: params.notificationEventKey,
  });

  return { delivered, removed, failed, failures };
}

export async function sendPushToTokens(
  tokens: string[],
  payload: SendPushPayload,
  metadataOverride?: TokenMetadataOverride,
) {
  const messaging = getFirebaseAdminMessaging();
  if (!messaging) {
    return {
      ok: false,
      delivered: 0,
      removed: 0,
      failed: tokens.length,
      failures: [{ subscriptionId: "firebase-admin", reason: "Firebase Admin is not configured." }],
      message: "Firebase Admin is not configured.",
    };
  }

  const uniqueTokens = Array.from(new Set(tokens.map((token) => token.trim()).filter(Boolean)));
  if (uniqueTokens.length === 0) {
    return { ok: true, delivered: 0, removed: 0, failed: 0, failures: [], message: "No push tokens supplied." };
  }

  const supabase = getSupabaseAdmin();
  const { data: tokenMetadata, error: tokenMetadataError } = await supabase
    .from("fcm_tokens")
    .select("id,user_id,role,token,platform,app_type,device_id,enabled,updated_at,last_used_at,last_seen_at,created_at")
    .in("token", uniqueTokens);

  if (tokenMetadataError) {
    console.warn("[fcm] direct token metadata lookup failed; continuing with visible FCM payload", {
      reason: tokenMetadataError.message,
    });
  }

  const metadataByToken = new Map(
    (tokenMetadata ?? []).map((row) => [String(row.token), row]),
  );
  const fallbackTokenRow = (token: string) => ({
    id: null,
    user_id: null,
    role: metadataOverride?.role ?? null,
    token,
    platform: metadataOverride?.platform ?? null,
    app_type: metadataOverride?.appType ?? null,
    device_id: null,
    enabled: true,
    updated_at: null,
    last_used_at: null,
    last_seen_at: null,
    created_at: null,
  });
  const directRows = uniqueTokens.map((token) => metadataByToken.get(token) ?? {
    ...fallbackTokenRow(token),
  });
  const directCounts = tokenTargetCounts(directRows);
  console.info("[push] direct token target lookup", {
    tokenCount: uniqueTokens.length,
    androidTokenCount: directCounts.android,
    iosTokenCount: directCounts.ios,
    iosLegacyApnsTokenCount: directCounts.iosLegacyApns,
    webTokenCount: directCounts.web,
    unknownTokenCount: directCounts.unknown,
    targets: directRows.map((row) => ({
      platform: "platform" in row ? row.platform : null,
      appType: "app_type" in row ? row.app_type : null,
      role: "role" in row ? row.role : null,
      kind: tokenTargetKind(row),
      deviceId: "device_id" in row ? row.device_id ?? null : null,
    })),
  });

  const routingData = buildNotificationRoutingData({
    title: payload.title,
    url: payload.url || "/",
    data: payload.data,
  });
  const url = resolveNotificationTarget(routingData, "customer");
  routingData.url = url;
  const data = stringData(routingData, {
    title: payload.title,
    body: payload.body,
    url,
  });
  const { androidSound, androidChannelId } = pushSoundNames(payload.data);

  let delivered = 0;
  let removed = 0;
  let failed = 0;
  const failures: PushFailure[] = [];

  for (const token of uniqueTokens) {
    const tokenRow = metadataByToken.get(token) ?? fallbackTokenRow(token);
    const tokenKind = tokenTargetKind(tokenRow);
    const iosNativeToken = isIosNativeToken(tokenRow);

    if (isLegacyApnsDeviceToken(tokenRow)) {
      console.warn("[push] direct token skipped and deactivated because it is a raw APNs token, not an iOS FCM token", {
        tokenId: tokenRow.id,
        userId: tokenRow.user_id,
        role: tokenRow.role,
        platform: tokenRow.platform,
        appType: tokenRow.app_type,
        kind: tokenKind,
        tokenLength: token.trim().length,
      });
      if (tokenRow.id) {
        await supabase
          .from("fcm_tokens")
          .update({ is_active: false, enabled: false, updated_at: new Date().toISOString() })
          .eq("id", tokenRow.id);
      }
      removed += 1;
      continue;
    }

    try {
      const apns = apnsOptions(payload.title, payload.body, payload.data);
      console.info("[fcm] direct token send started", {
        tokenId: tokenRow?.id ?? null,
        userId: tokenRow?.user_id ?? null,
        role: tokenRow?.role ?? null,
        tokenSuffix: token.slice(-12),
        platform: tokenRow?.platform ?? "unknown",
        appType: tokenRow?.app_type ?? "unknown",
        kind: tokenKind,
        usedTopLevelNotification: true,
        apnsPriority: iosNativeToken ? apns.headers["apns-priority"] : null,
        apnsPushType: iosNativeToken ? apns.headers["apns-push-type"] : null,
        apnsSound: iosNativeToken ? apns.payload.aps.sound : null,
      });

      const responseId = await sendFirebaseMessage(messaging, buildVisibleFirebaseMessage({
        token,
        title: payload.title,
        body: payload.body,
        data,
        url,
        webLink: absoluteAppUrl(url),
        androidSound,
        androidChannelId,
        sourceData: payload.data,
      }), payload.data);
      delivered += 1;
      console.info("[fcm] direct token send ok", {
        tokenId: tokenRow?.id ?? null,
        userId: tokenRow?.user_id ?? null,
        role: tokenRow?.role ?? null,
        tokenSuffix: token.slice(-12),
        platform: tokenRow?.platform ?? "unknown",
        appType: tokenRow?.app_type ?? "unknown",
        kind: tokenKind,
        responseId,
      });
      await supabase
        .from("fcm_tokens")
        .update({ last_used_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("token", token);
    } catch (error: unknown) {
      const reason = getErrorMessage(error);
      const code = getFirebaseErrorCode(error);
      failed += 1;
      failures.push({ subscriptionId: token.slice(-12), reason });

      console.error("[fcm] direct token send failed", {
        tokenId: tokenRow?.id ?? null,
        userId: tokenRow?.user_id ?? null,
        role: tokenRow?.role ?? null,
        tokenSuffix: token.slice(-12),
        platform: tokenRow?.platform ?? "unknown",
        appType: tokenRow?.app_type ?? "unknown",
        kind: tokenKind,
        code,
        firebaseErrorCode: code || null,
        reason,
      });

      if (isInvalidFirebaseTokenError(error)) {
        await supabase
          .from("fcm_tokens")
          .update({ is_active: false, enabled: false, updated_at: new Date().toISOString() })
          .eq("token", token);
        console.warn("[push] direct token deactivated", {
          tokenId: tokenRow?.id ?? null,
          tokenSuffix: token.slice(-12),
          platform: tokenRow?.platform ?? "unknown",
          appType: tokenRow?.app_type ?? "unknown",
          kind: tokenKind,
          code,
          reason,
        });
        removed += 1;
      }
    }
  }

  return {
    ok: failed === 0 || delivered > 0,
    delivered,
    removed,
    failed,
    failures,
    message: "FCM direct token send finished.",
  };
}

export async function sendPushToRole(role: PushRole, payload: SendPushPayload) {
  return sendPushSafe({
    role,
    title: payload.title,
    body: payload.body,
    url: payload.url,
    data: payload.data,
  });
}

export async function sendPushNotification({
  userId,
  role,
  title,
  body,
  data,
}: {
  userId: string;
  role: PushRole;
  title: string;
  body: string;
  data?: PushData;
}) {
  return sendPushSafe({
    userIds: [userId],
    role,
    title,
    body,
    url: typeof data?.url === "string" ? data.url : undefined,
    data,
  });
}

export async function sendPushToTargets(params: SendPushParams) {
  const supabase = getSupabaseAdmin();
  const fcmResult = await sendFcmToTargets(params);

  try {
    ensureVapidConfigured();
  } catch (error: unknown) {
    if (fcmResult.delivered > 0 || fcmResult.failed > 0) {
      return {
        ok: true,
        delivered: fcmResult.delivered,
        removed: fcmResult.removed,
        failed: fcmResult.failed,
        failures: fcmResult.failures,
        message: "FCM push send finished. Web push skipped because VAPID is not configured.",
      };
    }
    throw error;
  }

  let query = supabase
    .from("push_subscriptions")
    .select("id,user_id,role,endpoint,subscription");

  if (params.userIds && params.userIds.length > 0) {
    query = query.in("user_id", params.userIds);
  }

  if (params.role) {
    query = query.eq("role", params.role);
  }

  if ((!params.userIds || params.userIds.length === 0) && !params.role) {
    throw new Error("No push target was supplied.");
  }

  const { data: subscriptions, error } = await query;

  if (error) {
    throw new Error(error.message);
  }

  if (!subscriptions || subscriptions.length === 0) {
    if (fcmResult.delivered > 0 || fcmResult.failed > 0 || fcmResult.removed > 0) {
      return {
        ok: true,
        delivered: fcmResult.delivered,
        removed: fcmResult.removed,
        failed: fcmResult.failed,
        failures: fcmResult.failures,
        message: "FCM push send finished. No matching legacy Web Push subscriptions were found.",
      };
    }

    return {
      ok: true,
      delivered: 0,
      removed: 0,
      failed: 0,
      failures: [],
      message: "No matching push subscriptions were found.",
    };
  }

  const payload = JSON.stringify({
    title: params.title,
    body: params.body,
    url: params.url || "/",
    data: params.data ?? {},
  });

  let delivered = 0;
  let removed = 0;
  let failed = 0;
  const failures: PushFailure[] = [];

  for (const row of subscriptions) {
    try {
      await webpush.sendNotification(
        row.subscription as webpush.PushSubscription,
        payload
      );
      delivered += 1;
    } catch (error: unknown) {
      const { statusCode, reason } = getPushErrorDetails(error);

      failed += 1;
      failures.push({
        subscriptionId: String(row.id),
        reason,
      });

      console.error("[push] send failed", {
        subscriptionId: row.id,
        userId: row.user_id,
        role: row.role,
        statusCode,
        reason,
      });

      if (statusCode === 404 || statusCode === 410) {
        await supabase
          .from("push_subscriptions")
          .delete()
          .eq("endpoint", row.endpoint);

        removed += 1;
      }
    }
  }

  return {
    ok: true,
    delivered: delivered + fcmResult.delivered,
    removed: removed + fcmResult.removed,
    failed: failed + fcmResult.failed,
    failures: [...failures, ...fcmResult.failures],
    message: "Push send finished.",
  };
}

export async function sendPushSafe(params: SendPushParams) {
  try {
    const result = await sendPushToTargets(params);
    console.log("[push] result", result);
    return result;
  } catch (error: unknown) {
    const message = getErrorMessage(error);
    console.error("[push] fatal error", {
      title: params.title,
      url: params.url,
      role: params.role,
      userIds: params.userIds,
      error: message,
    });

    return {
      ok: false,
      delivered: 0,
      removed: 0,
      failed: 0,
      failures: [{ subscriptionId: "fatal", reason: message || "Unknown push error" }],
      message: message || "Push send failed.",
    };
  }
}
