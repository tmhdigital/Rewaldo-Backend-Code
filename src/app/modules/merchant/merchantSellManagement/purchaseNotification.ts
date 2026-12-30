import { Types } from "mongoose";
import { sendNotification } from "../../../../helpers/notificationsHelper";
import { logger } from "../../../../shared/logger";
import { notificationLink } from "../../../../shared/notificationLink";
import { getUserTier } from "../../../../shared/promotion/tier.util";
import { DigitalCard } from "../../customer/digitalCard/digitalCard.model";
import { NotificationType } from "../../notification/notification.model";
import { User } from "../../user/user.model";
import { Tier } from "../point&TierSystem/tier.model";
import { Sell } from "./merchantSellManagement.model";

const formatPoints = (points: number) => String(Number((points || 0).toFixed(2)));

/**
 * After a completed purchase, tells the customer
 *   1. how many points they earned (and used),
 *   2. that they reached a higher tier, when this purchase did that.
 * The tier is worked out the same way as the app's "Your Tier"
 * (getUserTierOfMerchant). Never throws.
 */
export const notifyPurchaseCompleted = async (
  sell: any,
  lifetimePoints: { before: number; after: number }
) => {
  try {
    const { merchantId, userId } = sell;
    const [merchant, card, tiers, spend] = await Promise.all([
      User.findById(merchantId).select("businessName fullName profile").lean<any>(),
      DigitalCard.findById(sell.digitalCardId).select("cardCode").lean<any>(),
      Tier.find({ admin: merchantId }).sort({ pointsThreshold: 1 }).lean<any[]>(),
      Sell.aggregate([
        {
          $match: {
            _id: { $ne: sell._id },
            userId: new Types.ObjectId(String(userId)),
            merchantId: new Types.ObjectId(String(merchantId)),
            status: "completed",
          },
        },
        { $group: { _id: null, total: { $sum: "$totalBill" } } },
      ]),
    ]);

    const merchantName = merchant?.businessName || merchant?.fullName || "the merchant";
    const earned = formatPoints(sell.pointsEarned);
    const redeemed = formatPoints(sell.pointRedeemed);

    const parts = [`Your purchase at ${merchantName} is complete.`];
    if (earned !== "0") parts.push(`You earned ${earned} points.`);
    if (redeemed !== "0") parts.push(`You used ${redeemed} points.`);

    await sendNotification({
      userIds: [userId],
      title: earned !== "0" ? `You earned ${earned} points` : "Purchase complete",
      body: parts.join(" "),
      type: NotificationType.POINTS,
      metadata: notificationLink.pointsHistory({
        merchantId,
        digitalCardId: sell.digitalCardId,
        cardCode: card?.cardCode,
        merchantName,
        image: merchant?.profile,
      }),
    });

    const spentBefore = spend[0]?.total || 0;
    const oldTier = getUserTier(tiers, lifetimePoints.before, spentBefore) as any;
    const newTier = getUserTier(
      tiers,
      lifetimePoints.after,
      spentBefore + (sell.totalBill || 0)
    ) as any;

    if (newTier && (!oldTier || newTier.pointsThreshold > oldTier.pointsThreshold)) {
      await sendNotification({
        userIds: [userId],
        title: "Congratulations! You reached a new tier",
        body: `You are now in the "${newTier.name}" tier at ${merchantName}.`,
        type: NotificationType.POINTS,
        metadata: notificationLink.pointsTier(merchantId),
      });
    }
  } catch (err) {
    logger.error("Purchase notification failed", err);
  }
};
