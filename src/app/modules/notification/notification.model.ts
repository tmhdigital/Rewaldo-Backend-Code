import { Schema, model } from "mongoose";
import {
  INotification,
  IUserNotification,
  NotificationModel,
  UserNotificationModel,
} from "./notification.interface";

export enum NotificationType {
  SYSTEM = "system",
  POLICY = "policy",
  POINTS = "points",
  PAYMENT = "payment",
  SUBSCRIPTION = "subscription",
  REFERRAL = "referral",
  PROMOTION = "promotion",
  WELCOME = "welcome",
  DELETION = "deletion",
  MANUAL = "manual",
}

/** Where a notification came from (used for the admin push history). */
export enum NotificationSource {
  SYSTEM = "system",
  ADMIN_PUSH = "admin_push",
  MERCHANT_PROMO = "merchant_promo",
}

/**
 * How long a notification stays in a user's list. Older inbox rows are
 * hidden, then deleted by the cleanup cron; the notification itself is kept.
 */
export const NOTIFICATION_VISIBLE_MONTHS = 6;

export const notificationVisibleSince = (now = new Date()) => {
  const d = new Date(now);
  d.setMonth(d.getMonth() - NOTIFICATION_VISIBLE_MONTHS);
  return d;
};

/* ------------------------------------------------------------------ */
/* Notification: the content, saved ONCE per send                       */
/* ------------------------------------------------------------------ */
const notificationSchema = new Schema<INotification, NotificationModel>(
  {
    title: { type: String, required: true },
    body: { type: String, required: true },
    type: {
      type: String,
      enum: Object.values(NotificationType),
      required: true,
    },
    attachments: [{ type: String }],
    metadata: { type: Schema.Types.Mixed },

    source: {
      type: String,
      enum: Object.values(NotificationSource),
      default: NotificationSource.SYSTEM,
      index: true,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },

    // Delivery summary (shown in the admin push history)
    recipientCount: { type: Number, default: 0 },
    pushSuccessCount: { type: Number, default: 0 },
    pushFailureCount: { type: Number, default: 0 },
    audience: { type: Schema.Types.Mixed },
  },
  { timestamps: true, collection: "notifications" }
);

notificationSchema.index({ source: 1, createdAt: -1 });

export const Notification = model<INotification, NotificationModel>(
  "Notification",
  notificationSchema
);

/* ------------------------------------------------------------------ */
/* UserNotification: one small row per recipient (the user's inbox)     */
/* ------------------------------------------------------------------ */
const userNotificationSchema = new Schema<IUserNotification, UserNotificationModel>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    notificationId: {
      type: Schema.Types.ObjectId,
      ref: "Notification",
      required: true,
    },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    // Soft delete: hidden from the user. The row itself is deleted by the
    // cleanup cron once it is older than 6 months (cleanupOldUserNotifications).
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "user_notifications" }
);

// One row per user per notification
userNotificationSchema.index({ userId: 1, notificationId: 1 }, { unique: true });
// List: find({ userId, deletedAt: null, createdAt >= since }).sort({ createdAt: -1 })
userNotificationSchema.index({ userId: 1, deletedAt: 1, createdAt: -1 });
// Unread count
userNotificationSchema.index({ userId: 1, isRead: 1, deletedAt: 1, createdAt: -1 });
// Cleanup cron: delete rows older than 6 months
userNotificationSchema.index({ createdAt: 1 });

export const UserNotification = model<IUserNotification, UserNotificationModel>(
  "UserNotification",
  userNotificationSchema
);
