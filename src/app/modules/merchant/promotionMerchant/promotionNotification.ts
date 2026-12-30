import { Types } from "mongoose";
import { sendNotification } from "../../../../helpers/notificationsHelper";
import { logger } from "../../../../shared/logger";
import { notificationLink } from "../../../../shared/notificationLink";
import { NotificationType } from "../../notification/notification.model";
import { User } from "../../user/user.model";
import { getCardHolderIdsForSegment } from "../merchantCustomer/cardHolders";

interface CreatedPromotion {
  _id: Types.ObjectId | string;
  merchantId: Types.ObjectId | string;
  name: string;
  discountPercentage: number;
  customerSegment: string;
  startDate: Date | string;
  endDate: Date | string;
  image?: string;
  status?: string;
}

// Pakistan has no daylight saving: always UTC+5
const PK_OFFSET_MS = 5 * 60 * 60 * 1000;

/**
 * True when the promotion runs today. Start / end dates are saved as calendar
 * days in UTC, so they are compared with today's date in Pakistan; otherwise
 * "today" picked between 00:00 and 05:00 would count as a future date.
 */
export const isPromotionRunning = (
  promo: Pick<CreatedPromotion, "startDate" | "endDate">,
  now = new Date()
) => {
  const today = new Date(now.getTime() + PK_OFFSET_MS).toISOString().slice(0, 10);
  const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
  return day(promo.startDate) <= today && today <= day(promo.endDate);
};

/**
 * Tells the merchant's card holders about a new promotion.
 * - Only the customers of the promotion's segment.
 * - A promotion that starts in the future is NOT announced, now or later.
 * Never throws.
 */
export const notifyCardHoldersOfPromotion = async (promo: CreatedPromotion) => {
  try {
    if (promo.status && promo.status !== "active") return;
    if (!isPromotionRunning(promo)) return;

    const userIds = await getCardHolderIdsForSegment(
      promo.merchantId,
      promo.customerSegment
    );
    if (!userIds.length) return;

    const merchant: any = await User.findById(promo.merchantId)
      .select("businessName fullName")
      .lean();
    const merchantName = merchant?.businessName || merchant?.fullName || "a merchant";

    await sendNotification({
      userIds,
      title: `New promotion from ${merchantName}`,
      body: `"${promo.name}": ${promo.discountPercentage}% off. Tap to see the details.`,
      type: NotificationType.PROMOTION,
      metadata: notificationLink.promotion(promo.merchantId, promo._id),
      attachments: promo.image ? [promo.image] : [],
      createdBy: promo.merchantId,
    });
  } catch (err) {
    logger.error("New promotion notification failed", err);
  }
};
