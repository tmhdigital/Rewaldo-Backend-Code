import { subMonths } from "date-fns";
import { DigitalCard } from "../app/modules/customer/digitalCard/digitalCard.model";
import { TIER_INACTIVITY_MONTHS } from "../app/modules/customer/digitalCard/tierActivity";
import { Sell } from "../app/modules/merchant/merchantSellManagement/merchantSellManagement.model";
import { Tier } from "../app/modules/merchant/point&TierSystem/tier.model";
import { logger } from "../shared/logger";
import { auditLog } from "../app/modules/auditLog/audit.helper";
import {
  notifyTierDowngrades,
  TierDowngrade,
} from "../app/modules/merchant/point&TierSystem/tierNotification";

/**
 * Daily job: drop one tier for cards with no completed purchase in the last
 * TIER_INACTIVITY_MONTHS.
 *
 * - At most one tier per inactivity period (tracked by tierDowngradedAt).
 * - Points are not deleted: lifetime points above the lower tier's threshold
 *   move to lockedLifetimePoints and come back on the next purchase
 *   (see tierActivity.ts). availablePoints are never touched.
 * - Cards created before lastPurchaseAt existed are backfilled from their
 *   latest completed sale; with no sale at all, inactivity counts from the
 *   card's creation date.
 */
export const downgradeInactiveTiers = async () => {
  const now = new Date();
  const cutoff = subMonths(now, TIER_INACTIVITY_MONTHS);
  const tiersByMerchant = new Map<string, any[]>();
  const drops: TierDowngrade[] = [];
  let downgraded = 0;

  const getMerchantTiers = async (merchantId: string) => {
    if (!tiersByMerchant.has(merchantId)) {
      const tiers = await Tier.find({ admin: merchantId, isActive: true })
        .sort({ pointsThreshold: 1 })
        .lean();
      tiersByMerchant.set(merchantId, tiers);
    }
    return tiersByMerchant.get(merchantId)!;
  };

  const cursor = DigitalCard.find({
    lifeTimeEarnPoints: { $gt: 0 },
    $and: [
      {
        $or: [
          { lastPurchaseAt: { $lt: cutoff } },
          // `null` also matches cards where the field does not exist yet.
          { lastPurchaseAt: null, createdAt: { $lt: cutoff } },
        ],
      },
      {
        $or: [{ tierDowngradedAt: null }, { tierDowngradedAt: { $lt: cutoff } }],
      },
    ],
  })
    .select("userId merchantId lifeTimeEarnPoints lockedLifetimePoints lastPurchaseAt")
    .lean()
    .cursor();

  for await (const card of cursor) {
    try {
      let lastPurchaseAt: Date | null = card.lastPurchaseAt ?? null;

      // Old card: find its real last purchase once and store it.
      if (!lastPurchaseAt) {
        const lastSale = await Sell.findOne({
          userId: card.userId,
          merchantId: card.merchantId,
          status: "completed",
        })
          .sort({ createdAt: -1 })
          .select("createdAt")
          .lean();

        if (lastSale?.createdAt) {
          lastPurchaseAt = lastSale.createdAt;
          await DigitalCard.updateOne(
            { _id: card._id, lastPurchaseAt: null },
            { $set: { lastPurchaseAt } },
            { timestamps: false }
          );
          if (lastPurchaseAt >= cutoff) continue; // still active
        }
      }

      const tiers = await getMerchantTiers(card.merchantId.toString());
      if (!tiers.length) continue;

      const points = card.lifeTimeEarnPoints || 0;
      let currentIndex = -1;
      for (let i = 0; i < tiers.length; i++) {
        if (points >= tiers[i].pointsThreshold) currentIndex = i;
        else break;
      }

      // Not in a tier above the lowest one: nothing to drop.
      if (currentIndex <= 0) continue;

      const lowerTier = tiers[currentIndex - 1];
      const lockedNow = Number((points - lowerTier.pointsThreshold).toFixed(4));

      // Only apply if the card has not changed since it was read
      // (e.g. a purchase completed meanwhile). `lastPurchaseAt` is the value
      // after any backfill above, so a backfilled card drops on this run.
      const result = await DigitalCard.updateOne(
        {
          _id: card._id,
          lifeTimeEarnPoints: card.lifeTimeEarnPoints,
          lastPurchaseAt,
        },
        {
          $set: {
            lifeTimeEarnPoints: lowerTier.pointsThreshold,
            tier: lowerTier.name,
            tierDowngradedAt: now,
          },
          $inc: { lockedLifetimePoints: lockedNow },
        }
      );

      if (result.modifiedCount) {
        downgraded++;
        drops.push({
          userId: card.userId.toString(),
          merchantId: card.merchantId.toString(),
          fromTier: tiers[currentIndex].name,
          toTier: lowerTier.name,
        });
        // Customer khud user column mein dikhe; kaam system (cron) ne kiya
        auditLog(null, {
          action: "TIER_DOWNGRADED",
          actor: { userId: card.userId },
          target: { kind: "DigitalCard", id: card._id },
          details: ({ actorName }) =>
            `${actorName} moved from ${tiers[currentIndex].name} to ${lowerTier.name}`,
          metadata: {
            triggeredBy: "System",
            merchantId: card.merchantId,
            fromTier: tiers[currentIndex].name,
            toTier: lowerTier.name,
          },
        });
      }
    } catch (err) {
      logger.error(`[TierDowngrade] Failed for card ${card._id}`, err);
    }
  }

  await notifyTierDowngrades(drops);

  logger.info(`[TierDowngrade] ${downgraded} card(s) dropped one tier for inactivity`);
};
