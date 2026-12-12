export const DISPATCH_CONFIG = {
  // 40s: data showed accepted offers often took 20s+ and many timed out at 25s.
  escalationSeconds: 40,
  acceptWindowSeconds: 40,
  cycleCooldownSeconds: 0,
  gpsFreshnessSeconds: 90,
  // Online drivers whose app has been asleep up to a day still get offers by push.
  // Was 8 h: iPhones left online overnight dropped out. Missed offers still set a driver offline.
  backgroundOfferEligibilitySeconds: 24 * 60 * 60,
  initialRadiusKm: 8,
  expandedRadiusKm: 20,
  maxSearchSeconds: 30 * 60,
  maxCycles: 3,
  maxCandidatesPerStep: 25,
  notificationConcurrency: 5,
} as const;

export function isDispatchExpired(requestedAt: string | null | undefined, nowMs = Date.now()) {
  const requestedAtMs = requestedAt ? new Date(requestedAt).getTime() : Number.NaN;
  if (!Number.isFinite(requestedAtMs)) return false;
  return nowMs - requestedAtMs >= DISPATCH_CONFIG.maxSearchSeconds * 1000;
}

export function dispatchRadiusForCycle(cycle: number) {
  if (cycle <= 1) return DISPATCH_CONFIG.initialRadiusKm;
  const progress = Math.min(1, (cycle - 1) / Math.max(1, DISPATCH_CONFIG.maxCycles - 1));
  return Math.round(
    (DISPATCH_CONFIG.initialRadiusKm +
      (DISPATCH_CONFIG.expandedRadiusKm - DISPATCH_CONFIG.initialRadiusKm) * progress) *
      10,
  ) / 10;
}
