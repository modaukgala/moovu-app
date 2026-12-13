/** Admin: show how card-trip earnings were used to pay commission owed. Pure. */
export type OffsetTrip = { id: string; earnedAt: string; payableCents: number };
export type OffsetTripResult = OffsetTrip & { toCommissionCents: number; payoutDueCents: number };

/**
 * Commission is settled first, oldest card trip first: each trip's driver share pays off what is
 * still owed, and only what is left over becomes payout. Totals match the finance position:
 * sum(toCommission) = min(cardEarnings, debt); sum(payoutDue) = max(0, cardEarnings - debt).
 */
export function allocateCardEarnings(trips: OffsetTrip[], commissionDebtCents: number): OffsetTripResult[] {
  let debtLeft = Math.max(0, Math.round(commissionDebtCents));
  return [...trips]
    .sort((a, b) => a.earnedAt.localeCompare(b.earnedAt))
    .map((t) => {
      const share = Math.max(0, Math.round(t.payableCents));
      const toCommissionCents = Math.min(share, debtLeft);
      debtLeft -= toCommissionCents;
      return { ...t, toCommissionCents, payoutDueCents: share - toCommissionCents };
    });
}
