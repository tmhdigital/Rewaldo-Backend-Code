import { Types } from "mongoose";
import { sendNotification } from "../../../helpers/notificationsHelper";
import { logger } from "../../../shared/logger";
import { notificationLink } from "../../../shared/notificationLink";
import { NotificationType } from "../notification/notification.model";
import { KuickpayOrder } from "./kuickpayOrder.model";

/**
 * "Payment successful" for a paid membership order. Kuickpay can confirm one
 * order up to three times at the same moment (redirect, IPN, app), so the
 * order is claimed first and the customer hears about it once. Never throws.
 */
export const notifyMembershipPaid = async (input: {
  orderId: string;
  userId: Types.ObjectId;
  packageTitle?: string;
  activeUntil?: Date | null;
}) => {
  try {
    const claim = await KuickpayOrder.updateOne(
      { orderId: input.orderId, customerNotifiedAt: null },
      { $set: { customerNotifiedAt: new Date() } }
    );
    if (!claim.modifiedCount) return;

    const until = input.activeUntil
      ? ` until ${new Date(input.activeUntil).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
          timeZone: "Asia/Karachi",
        })}`
      : "";

    await sendNotification({
      userIds: [input.userId],
      title: "Payment successful",
      body: `Your "${input.packageTitle || "Membership"}" membership is active${until}.`,
      type: NotificationType.PAYMENT,
      metadata: notificationLink.membership(),
    });
  } catch (err) {
    logger.error("Membership payment notification failed", err);
  }
};
