import { logger } from "../shared/logger";
import {
  UserNotification,
  notificationVisibleSince,
} from "../app/modules/notification/notification.model";

const BATCH_SIZE = 5000;

/**
 * Deletes users' inbox rows (user_notifications) older than 6 months.
 * Users can no longer see them anyway (the list only shows 6 months).
 *
 * The notification itself (notification_messages: title, body, image,
 * push counts used by Push History) is NOT deleted.
 *
 * Deletes in batches so one big run does not hold the database for long.
 */
export const cleanupOldUserNotificationsJob = async () => {
  const cutoff = notificationVisibleSince();
  let total = 0;

  for (;;) {
    const batch = await UserNotification.find({ createdAt: { $lt: cutoff } })
      .select("_id")
      .limit(BATCH_SIZE)
      .lean();
    if (!batch.length) break;

    const { deletedCount } = await UserNotification.deleteMany({
      _id: { $in: batch.map((r) => r._id) },
    });
    total += deletedCount ?? 0;
    if (batch.length < BATCH_SIZE) break;
  }

  logger.info(
    `[CRON] ${total} user notification row(s) older than ${cutoff.toISOString()} removed`
  );
};
