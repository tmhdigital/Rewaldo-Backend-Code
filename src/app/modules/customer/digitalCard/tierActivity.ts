/**
 * Tier inactivity rules, shared by checkout and the daily downgrade job.
 *
 * - A card that has had no completed purchase for TIER_INACTIVITY_MONTHS
 *   drops one tier (at most one tier per inactivity period).
 * - Dropping a tier does not delete points: the lifetime points above the
 *   lower tier's threshold move to `lockedLifetimePoints`.
 * - On the next completed purchase those locked points are added back, and
 *   that purchase already earns at the restored tier's rate.
 * - `availablePoints` (points the customer can spend) are never touched.
 */

export const TIER_INACTIVITY_MONTHS = 6;

type TierCard = {
  lifeTimeEarnPoints?: number | null;
  lockedLifetimePoints?: number | null;
  lastPurchaseAt?: Date | null;
  tierDowngradedAt?: Date | null;
};

const round4 = (value: number) => Number(value.toFixed(4));

/**
 * Lifetime points used to pick the tier at checkout: what the customer has
 * now plus anything locked by an inactivity downgrade, because the purchase
 * being made is exactly what unlocks them.
 */
export const effectiveLifetimePoints = (card: TierCard): number =>
  (card.lifeTimeEarnPoints || 0) + (card.lockedLifetimePoints || 0);

/**
 * Apply a completed purchase to a card: unlock locked points, add the points
 * earned, and record the purchase time. Mutates the document; caller saves.
 */
export const applyCompletedPurchase = (
  card: TierCard,
  pointsEarned: number,
  now: Date = new Date()
) => {
  const total =
    (card.lifeTimeEarnPoints || 0) +
    (card.lockedLifetimePoints || 0) +
    (pointsEarned || 0);

  card.lifeTimeEarnPoints = Math.max(round4(total), 0);
  card.lockedLifetimePoints = 0;
  card.lastPurchaseAt = now;
  card.tierDowngradedAt = null;
};
