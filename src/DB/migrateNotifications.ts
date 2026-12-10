import mongoose from "mongoose";
import {
  LegacyNotification,
  Notification,
  NotificationSource,
  UserNotification,
} from "../app/modules/notification/notification.model";
import { logger } from "../shared/logger";

/**
 * One-time move from the old notifications (one full copy per user, in the
 * `notifications` collection) to the new model: content saved once
 * (`notification_messages`) + one inbox row per user (`user_notifications`).
 *
 * - Copies of the same broadcast (same title, body, type, attachments, sent
 *   in the same second) become ONE notification.
 * - Each user keeps their read / unread state and the original date.
 * - The old collection is NOT changed or deleted (it stays as a backup).
 * - Safe to run again: rows already moved (by legacyId) are skipped, and a
 *   lock document makes sure only one worker runs it.
 */
const MIGRATION_ID = "notifications_v2_inbox";
const STALE_LOCK_MS = 30 * 60 * 1000;

type LegacyDoc = {
  _id: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId;
  title?: string;
  body?: string;
  type?: string;
  isRead?: boolean;
  attachments?: string[];
  createdAt?: Date;
  updatedAt?: Date;
};

const migrations = () => mongoose.connection.collection<{ _id: string } & Record<string, any>>("migrations");

const acquireLock = async (): Promise<boolean> => {
  const now = new Date();
  try {
    await migrations().insertOne({ _id: MIGRATION_ID, status: "running", startedAt: now });
    return true;
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
  }

  // Exists: done, running elsewhere, or a crashed run that left it "running"
  const taken = await migrations().findOneAndUpdate(
    {
      _id: MIGRATION_ID,
      status: "running",
      startedAt: { $lt: new Date(now.getTime() - STALE_LOCK_MS) },
    },
    { $set: { startedAt: now } }
  );
  return Boolean(taken);
};

const bucketKey = (doc: LegacyDoc) =>
  [
    doc.title ?? "",
    doc.body ?? "",
    doc.type ?? "",
    (doc.attachments || []).join("|"),
  ].join("\u0001");

const secondOf = (doc: LegacyDoc) =>
  Math.floor(new Date(doc.createdAt || 0).getTime() / 1000);

const flushGroup = async (docs: LegacyDoc[]) => {
  const valid = docs.filter((d) => d.userId && d.title && d.body);
  if (!valid.length) return { notifications: 0, rows: 0 };

  const already = await UserNotification.find({
    legacyId: { $in: valid.map((d) => d._id) },
  })
    .select("legacyId")
    .lean();
  const done = new Set(already.map((r: any) => r.legacyId.toString()));
  const todo = valid.filter((d) => !done.has(d._id.toString()));
  if (!todo.length) return { notifications: 0, rows: 0 };

  const first = todo[0];
  const createdAt = first.createdAt || new Date();
  const notificationId = new mongoose.Types.ObjectId();

  // Raw inserts keep the original dates (Mongoose timestamps would overwrite them)
  await Notification.collection.insertOne({
    _id: notificationId,
    title: first.title,
    body: first.body,
    type: first.type || "system",
    attachments: first.attachments || [],
    source: NotificationSource.SYSTEM,
    recipientCount: todo.length,
    pushSuccessCount: 0,
    pushFailureCount: 0,
    createdAt,
    updatedAt: createdAt,
  });

  const rows = todo.map((d) => ({
    userId: d.userId,
    notificationId,
    isRead: Boolean(d.isRead),
    readAt: d.isRead ? d.updatedAt || d.createdAt || createdAt : null,
    deletedAt: null,
    legacyId: d._id,
    createdAt: d.createdAt || createdAt,
    updatedAt: d.updatedAt || d.createdAt || createdAt,
  }));

  let inserted = rows.length;
  try {
    await UserNotification.collection.insertMany(rows, { ordered: false });
  } catch (err: any) {
    // Duplicates (already moved / same user twice) are expected and skipped
    if (err?.code !== 11000 && !err?.writeErrors) throw err;
    inserted = err?.result?.insertedCount ?? err?.insertedCount ?? 0;
  }

  return { notifications: 1, rows: inserted };
};

export const migrateLegacyNotifications = async () => {
  if (!(await acquireLock())) {
    logger.info("[MIGRATION] notifications: already done or running elsewhere");
    return;
  }

  logger.info("[MIGRATION] notifications: started");
  const started = Date.now();
  let notifications = 0;
  let rows = 0;
  let read = 0;

  try {
    // The unique legacyId index must exist before inserting
    await UserNotification.init();
    await Notification.init();

    const cursor = LegacyNotification.find({})
      .sort({ createdAt: 1, _id: 1 })
      .lean<LegacyDoc[]>()
      .cursor({ batchSize: 1000 });

    let currentSecond: number | null = null;
    let groups = new Map<string, LegacyDoc[]>();

    const flushAll = async () => {
      for (const docs of groups.values()) {
        const r = await flushGroup(docs);
        notifications += r.notifications;
        rows += r.rows;
      }
      groups = new Map();
    };

    for await (const doc of cursor as AsyncIterable<LegacyDoc>) {
      read++;
      const second = secondOf(doc);
      if (currentSecond !== null && second !== currentSecond) {
        await flushAll();
      }
      currentSecond = second;

      const key = bucketKey(doc);
      const list = groups.get(key);
      if (list) list.push(doc);
      else groups.set(key, [doc]);
    }
    await flushAll();

    await migrations().updateOne(
      { _id: MIGRATION_ID },
      {
        $set: {
          status: "done",
          finishedAt: new Date(),
          legacyRead: read,
          notificationsCreated: notifications,
          inboxRowsCreated: rows,
        },
      }
    );

    logger.info(
      `[MIGRATION] notifications: done in ${Math.round((Date.now() - started) / 1000)}s ` +
        `(old: ${read}, notifications: ${notifications}, inbox rows: ${rows})`
    );
  } catch (err) {
    // Leave the lock "running": it is retried after STALE_LOCK_MS / next start
    logger.error("[MIGRATION] notifications: failed (will retry on a later start)", err);
    await migrations()
      .updateOne(
        { _id: MIGRATION_ID },
        { $set: { startedAt: new Date(0), lastError: String((err as Error)?.message || err) } }
      )
      .catch(() => undefined);
  }
};
