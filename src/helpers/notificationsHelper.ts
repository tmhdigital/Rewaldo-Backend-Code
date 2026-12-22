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
import { pushToUsers, PushResult } from "./pushHelper";
import { timeAgo } from "../utils/timeAgo";
import { DeliveryJob, enqueueDeliveries } from "./notificationQueue";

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

export interface SendNotificationResult {
  notification: any;
  recipientCount: number;
  /**
   * Push counts. When the delivery was queued these are 0 here; the worker
   * adds the real counts to the notification (pushSuccessCount / pushFailureCount).
   */
  push: PushResult;
  /** True when delivery runs in the background queue. */
  queued: boolean;
}

/** Recipients per delivery chunk (one queue job, one inbox insert). */
export const DELIVERY_CHUNK = 1000;

const isDuplicateKeyOnly = (err: any) => {
  const list = Array.isArray(err?.writeErrors)
    ? err.writeErrors
    : err?.writeErrors
      ? [err.writeErrors]
      : [];
  if (!list.length) return err?.code === 11000;
  return list.every((e: any) => (e?.code ?? e?.err?.code) === 11000);
};

/**
 * Delivers one chunk: inbox rows, live socket event, push.
 *
 * Safe to run again for the same chunk (a queue retry): the unique index on
 * { userId, notificationId } skips inbox rows that already exist. Only the
 * inbox write can throw, and it happens before the socket event and the push,
 * so a retry never sends the push twice.
 */
export const deliverNotificationChunk = async (
  job: DeliveryJob,
  options: { throwOnInboxError?: boolean } = { throwOnInboxError: true }
): Promise<PushResult> => {
  const notificationId = new Types.ObjectId(job.notificationId);
  const createdAt = new Date(job.createdAt);

  // 1. Inbox rows
  const rows = job.userIds.map((userId) => ({
    userId: new Types.ObjectId(userId),
    notificationId,
    createdAt,
    updatedAt: createdAt,
  }));
  try {
    await UserNotification.insertMany(rows, { ordered: false });
  } catch (err) {
    if (!isDuplicateKeyOnly(err)) {
      logger.error("Saving inbox rows failed (partly)", err);
      if (options.throwOnInboxError) throw err;
    }
  }

  // 2. Live: same shape as the list items, so old app versions can read it
  if (job.sendSocket) {
    try {
      emitToUsers(job.userIds, "newNotification", {
        _id: job.notificationId,
        notificationId: job.notificationId,
        title: job.title,
        body: job.body,
        type: job.type,
        attachments: job.attachments || [],
        metadata: job.metadata || {},
        isRead: false,
        createdAt,
        updatedAt: createdAt,
        timeAgo: timeAgo(createdAt),
      });
    } catch (err) {
      logger.error("Live notification emit failed", err);
    }
  }

  // 3. Push (pushToUsers never throws)
  if (!job.sendPush) return { successCount: 0, failureCount: 0 };

  const push = await pushToUsers(job.userIds, {
    title: job.title,
    body: job.body,
    type: job.type as NotificationType,
    imageUrl: job.attachments?.[0],
    data: {
      notificationId: job.notificationId,
      ...(job.metadata || {}),
    },
  });

  if (push.successCount || push.failureCount) {
    await Notification.updateOne(
      { _id: notificationId },
      {
        $inc: {
          pushSuccessCount: push.successCount,
          pushFailureCount: push.failureCount,
        },
      }
    ).catch(() => undefined);
  }

  return push;
};

/**
 * Same as sendNotification, but throws when the notification cannot be
 * saved. Use it where the caller must report the failure (admin and
 * merchant push screens).
 */
export const sendNotificationStrict = async ({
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
}: SendNotificationInput): Promise<SendNotificationResult | null> => {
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

  const notificationId = notification._id.toString();
  const createdAt = (notification.createdAt as Date).toISOString();
  const jobs: DeliveryJob[] = [];
  for (let i = 0; i < recipients.length; i += DELIVERY_CHUNK) {
    jobs.push({
      notificationId,
      userIds: recipients.slice(i, i + DELIVERY_CHUNK),
      title,
      body,
      type,
      metadata,
      attachments: notification.attachments || [],
      createdAt,
      sendSocket,
      sendPush,
    });
  }

  // 2. Inbox rows, live event and push: in the background queue when Redis
  //    is available, otherwise right here (same as before).
  const push: PushResult = { successCount: 0, failureCount: 0 };
  const queued = await enqueueDeliveries(jobs);
  if (!queued) {
    for (const job of jobs) {
      const result = await deliverNotificationChunk(job, { throwOnInboxError: false });
      push.successCount += result.successCount;
      push.failureCount += result.failureCount;
    }
  }

  return { notification, recipientCount: recipients.length, push, queued };
};

/**
 * The single way to notify users:
 *   1. saves the notification content ONCE,
 *   2. adds one small inbox row per recipient (read / deleted state),
 *   3. sends it live to each recipient's socket room,
 *   4. sends a push (respecting each user's notification settings).
 *
 * Never throws: a failed notification must not fail (or half-undo) the
 * action that triggered it. Returns null when nothing was sent.
 */
export const sendNotification = async (
  input: SendNotificationInput
): Promise<SendNotificationResult | null> => {
  try {
    return await sendNotificationStrict(input);
  } catch (err) {
    logger.error(`sendNotification failed: "${input?.title}"`, err);
    return null;
  }
};
