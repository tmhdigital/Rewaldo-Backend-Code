import type { MulticastMessage } from "firebase-admin/messaging";
import { Types } from "mongoose";
import admin from "../config/firebase";
import { User } from "../app/modules/user/user.model";
import { NotificationType } from "../app/modules/notification/notification.model";
import { removeInvalidFcmTokens } from "./removeInvalidFcmTokens";
import { logger } from "../shared/logger";

type Id = string | Types.ObjectId;

export interface PushInput {
  title: string;
  body: string;
  /** Used for the user's notification settings (e.g. referral, subscription). */
  type?: NotificationType;
  /** Extra data for the app (all values are sent as strings). */
  data?: Record<string, unknown>;
  /** Shown as the notification picture. Only absolute https URLs are used. */
  imageUrl?: string;
}

export interface PushResult {
  successCount: number;
  failureCount: number;
}

// Which notification-settings switch (customer app) can turn a type's push off
const SETTING_BY_TYPE: Partial<Record<NotificationType, string>> = {
  [NotificationType.REFERRAL]: "referralNotifications",
  [NotificationType.SUBSCRIPTION]: "subscriptionNotifications",
  [NotificationType.PAYMENT]: "subscriptionNotifications",
};

const FCM_BATCH = 500; // FCM multicast limit
const ID_BATCH = 1000;

const chunk = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

const toStringData = (data?: Record<string, unknown>) => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  }
  return out;
};

/** FCM rejects the whole message for a relative or http image URL. */
export const httpsImageOrUndefined = (url?: string | null) =>
  typeof url === "string" && /^https:\/\//i.test(url) ? url : undefined;

/**
 * Sends one push to many users. Respects each user's notification settings
 * (push switched off, or the switch for this type), skips users without a
 * token, removes tokens FCM reports as dead, and never throws: a failed push
 * must not fail the action that triggered it.
 */
export const pushToUsers = async (
  userIds: Id[],
  input: PushInput
): Promise<PushResult> => {
  const result: PushResult = { successCount: 0, failureCount: 0 };
  if (!userIds?.length) return result;

  try {
    const setting = input.type ? SETTING_BY_TYPE[input.type] : undefined;
    const tokens = new Set<string>();

    for (const ids of chunk(userIds.map(String), ID_BATCH)) {
      const users = await User.find({
        _id: { $in: ids },
        fcmToken: { $exists: true, $nin: [null, ""] },
        "notificationSettings.pushNotifications": { $ne: false },
        ...(setting && { [`notificationSettings.${setting}`]: { $ne: false } }),
      })
        .select("fcmToken")
        .lean();

      users.forEach((u: any) => u.fcmToken && tokens.add(u.fcmToken));
    }

    if (!tokens.size) return result;

    const imageUrl = httpsImageOrUndefined(input.imageUrl);
    const data = toStringData({
      ...input.data,
      ...(input.type && { type: input.type }),
      ...(imageUrl && { image: imageUrl }),
    });

    for (const batch of chunk(Array.from(tokens), FCM_BATCH)) {
      // android/apns blocks: high priority + sound so the notification pops
      // up (heads-up on Android, banner on iOS) instead of arriving silently.
      const message: MulticastMessage = {
        tokens: batch,
        notification: {
          title: input.title,
          body: input.body,
          ...(imageUrl && { imageUrl }),
        },
        data,
        android: {
          priority: "high",
          notification: {
            channelId: "high_importance_channel",
            sound: "default",
            ...(imageUrl && { imageUrl }),
          },
        },
        apns: {
          headers: { "apns-priority": "10" },
          // mutableContent lets the iOS Notification Service Extension attach the image
          payload: { aps: { sound: "default", ...(imageUrl && { mutableContent: true }) } },
          ...(imageUrl && { fcmOptions: { imageUrl } }),
        },
      };

      try {
        const response = await admin.messaging().sendEachForMulticast(message);
        result.successCount += response.successCount;
        result.failureCount += response.failureCount;
        await removeInvalidFcmTokens(batch, response);
      } catch (err) {
        result.failureCount += batch.length;
        logger.error("Push batch failed", err);
      }
    }
  } catch (err) {
    logger.error("pushToUsers failed", err);
  }

  return result;
};
