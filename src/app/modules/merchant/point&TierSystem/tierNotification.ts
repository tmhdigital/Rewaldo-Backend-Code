import { sendNotification } from "../../../../helpers/notificationsHelper";
import { logger } from "../../../../shared/logger";
import { notificationLink } from "../../../../shared/notificationLink";
import { NotificationType } from "../../notification/notification.model";
import { User } from "../../user/user.model";

export interface TierDowngrade {
  userId: string;
  merchantId: string;
  fromTier: string;
  toTier: string;
}

/**
 * Tells customers that the inactivity job moved them down a tier.
 * Same merchant + same tiers = same text, so each group is one notification.
 * Never throws.
 */
export const notifyTierDowngrades = async (drops: TierDowngrade[]) => {
  if (!drops.length) return;
  try {
    const merchants = await User.find({
      _id: { $in: Array.from(new Set(drops.map((d) => d.merchantId))) },
    })
      .select("businessName fullName")
      .lean<any[]>();
    const names = new Map<string, string>(
      merchants.map((m) => [m._id.toString(), m.businessName || m.fullName])
    );

    const groups = new Map<string, TierDowngrade[]>();
    for (const drop of drops) {
      const key = JSON.stringify([drop.merchantId, drop.fromTier, drop.toTier]);
      groups.set(key, [...(groups.get(key) || []), drop]);
    }

    for (const group of groups.values()) {
      const { merchantId, fromTier, toTier } = group[0];
      const merchantName = names.get(merchantId) || "the merchant";
      await sendNotification({
        userIds: group.map((d) => d.userId),
        title: `Your tier at ${merchantName} has changed`,
        body: `You moved from "${fromTier}" to "${toTier}" because you had no recent purchase. Your locked points come back on your next purchase.`,
        type: NotificationType.POINTS,
        metadata: notificationLink.pointsTier(merchantId),
      });
    }
  } catch (err) {
    logger.error("Tier downgrade notification failed", err);
  }
};
