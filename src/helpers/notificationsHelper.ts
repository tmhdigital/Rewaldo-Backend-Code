// src/helpers/notificationsHelper.ts

import { Types } from "mongoose";
import {
  Notification,
  NotificationSource,
  NotificationType,
  UserNotification,
} from "../app/modules/notification/notification.model";
import { logger } from "../shared/logger";
import { emitToUsers } from "./socketEmitter";
import { pushToUsers } from "./pushHelper";
import { timeAgo } from "../utils/timeAgo";

interface SendNotificationInput {
  userIds: (Types.ObjectId | string)[];
  title: string;
  body: string;
  type: NotificationType;
  metadata?: Record<string, unknown>;
  attachments?: string[];
  /**
   * socket: live update in the apps (always on).
   * push:   phone / browser push. On by default.
   */
  channel?: {
    socket?: boolean;
    push?: boolean;
  };
  source?: NotificationSource;
  createdBy?: Types.ObjectId | string;
  /** Saved with the notification for the admin push history. */
  audience?: Record<string, unknown>;
}

const INBOX_BATCH = 1000;

/**
 * The single way to notify users:
 *   1. saves the notification content ONCE,
 *   2. adds one small inbox row per recipient (read / deleted state),
 *   3. sends it live to each recipient's socket room,
 *   4. sends a push (respecting each user's notification settings).
 */
export const sendNotification = async ({
  userIds,
  title,
  body,
  type,
  metadata,
  attachments,
  channel,
  source = NotificationSource.SYSTEM,
  createdBy,
  audience,
}: SendNotificationInput) => {
  const recipients = Array.from(
    new Set((userIds || []).filter(Boolean).map((id) => id.toString()))
  ).filter((id) => Types.ObjectId.isValid(id));

  if (!recipients.length) return null;

  const sendSocket = channel?.socket !== false;
  const sendPush = channel?.push !== false;

  // 1. Content, once
  const notification = await Notification.create({
    title,
    body,
    type,
    attachments: attachments || [],
    metadata,
    source,
    createdBy,
    audience,
    recipientCount: recipients.length,
  });

  // 2. Inbox rows (batched so a broadcast to many users stays light)
  for (let i = 0; i < recipients.length; i += INBOX_BATCH) {
    const rows = recipients.slice(i, i + INBOX_BATCH).map((userId) => ({
      userId: new Types.ObjectId(userId),
      notificationId: notification._id,
      createdAt: notification.createdAt,
      updatedAt: notification.createdAt,
    }));
    try {
      await UserNotification.insertMany(rows, { ordered: false });
    } catch (err) {
      logger.error("Saving inbox rows failed (partly)", err);
    }
  }

  // 3. Live: same shape as the list items, so old app versions can read it
  if (sendSocket) {
    emitToUsers(recipients, "newNotification", {
      _id: notification._id.toString(),
      notificationId: notification._id.toString(),
      title,
      body,
      type,
      attachments: notification.attachments || [],
      metadata: metadata || {},
      isRead: false,
      createdAt: notification.createdAt,
      updatedAt: notification.createdAt,
      timeAgo: timeAgo(notification.createdAt as Date),
    });
  }

  // 4. Push
  if (sendPush) {
    const push = await pushToUsers(recipients, {
      title,
      body,
      type,
      imageUrl: attachments?.[0],
      data: {
        notificationId: notification._id.toString(),
        ...(metadata || {}),
      },
    });

    if (push.successCount || push.failureCount) {
      await Notification.updateOne(
        { _id: notification._id },
        {
          $set: {
            pushSuccessCount: push.successCount,
            pushFailureCount: push.failureCount,
          },
        }
      ).catch(() => undefined);
    }

    return { notification, recipientCount: recipients.length, push };
  }

  return {
    notification,
    recipientCount: recipients.length,
    push: { successCount: 0, failureCount: 0 },
  };
};
