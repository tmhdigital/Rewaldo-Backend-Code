import { JwtPayload } from "jsonwebtoken";
import { Types } from "mongoose";
import {
  NotificationType,
  UserNotification,
  notificationVisibleSince,
} from "./notification.model";

import { timeAgo } from "../../../utils/timeAgo";
import { sendNotification } from "../../../helpers/notificationsHelper";
import { emitToUser } from "../../../helpers/socketEmitter";
import ApiError from "../../../errors/ApiErrors";
import { StatusCodes } from "http-status-codes";

/**
 * Whose inbox a request works on. Merchant staff share their merchant's
 * notifications (list, read and delete), so they act on the merchant's inbox.
 */
export const inboxOwnerId = (user: JwtPayload): Types.ObjectId => {
  const id = user?.isSubMerchant && user?.merchantId ? user.merchantId : user?._id;
  return new Types.ObjectId(String(id));
};

/** Rows the user can still see: not deleted and not older than 6 months. */
const visibleFilter = (ownerId: Types.ObjectId) => ({
  userId: ownerId,
  deletedAt: null,
  createdAt: { $gte: notificationVisibleSince() },
});

/**
 * Old promo images were saved as a relative path ("/promotion/x.jpg").
 * The apps need a full URL, so relative ones get the server address.
 */
const absoluteUrl = (url: unknown, baseUrl?: string) => {
  if (typeof url !== "string" || !url.trim()) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (!baseUrl) return url;
  return `${baseUrl.replace(/\/$/, "")}/${url.replace(/^\/+/, "")}`;
};

const countUnread = (ownerId: Types.ObjectId) =>
  UserNotification.countDocuments({ ...visibleFilter(ownerId), isRead: false });

/** Tells the user's other open apps / tabs what changed, with the new count. */
const emitInboxUpdate = async (
  ownerId: Types.ObjectId,
  action: "read" | "readAll" | "delete" | "deleteAll",
  notificationId?: string
) => {
  const unreadCount = await countUnread(ownerId);
  emitToUser(ownerId, "notificationUpdate", {
    action,
    ...(notificationId && { notificationId }),
    unreadCount,
  });
  return unreadCount;
};

const getUserNotificationFromDB = async (
  user: JwtPayload,
  query: Record<string, any>,
  baseUrl?: string
) => {
  const ownerId = inboxOwnerId(user);
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  const filter = visibleFilter(ownerId);

  const [rows, total, unreadCount] = await Promise.all([
    UserNotification.aggregate([
      { $match: filter },
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $lookup: {
          from: "notification_messages",
          localField: "notificationId",
          foreignField: "_id",
          as: "content",
        },
      },
      { $unwind: "$content" },
    ]),
    UserNotification.countDocuments(filter),
    countUnread(ownerId),
  ]);

  // Same fields as before (old app versions read _id, title, body, type,
  // isRead, attachments, createdAt, timeAgo); `_id` is the notification id
  // used by the read / delete endpoints.
  const notifications = rows.map((row: any) => ({
    _id: row.content._id,
    notificationId: row.content._id,
    userId: row.userId,
    title: row.content.title,
    body: row.content.body,
    type: row.content.type,
    attachments: (row.content.attachments || [])
      .map((a: unknown) => absoluteUrl(a, baseUrl))
      .filter(Boolean),
    metadata: row.content.metadata || {},
    isRead: row.isRead,
    readAt: row.readAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    timeAgo: timeAgo(row.createdAt),
  }));

  return {
    data: { notifications, unreadCount },
    pagination: { total, limit, page, totalPage: Math.ceil(total / limit) },
  };
};

const getUnreadNotificationCountFromDB = async (user: JwtPayload) =>
  countUnread(inboxOwnerId(user));

const assertId = (id: string) => {
  if (!Types.ObjectId.isValid(id)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid notification id");
  }
};

/** Read all (the existing "Read All" button). */
const readUserNotificationToDB = async (user: JwtPayload) => {
  const ownerId = inboxOwnerId(user);
  await UserNotification.updateMany(
    { userId: ownerId, isRead: false, deletedAt: null },
    { $set: { isRead: true, readAt: new Date() } }
  );
  const unreadCount = await emitInboxUpdate(ownerId, "readAll");
  return { unreadCount };
};

const readSingleNotificationToDB = async (user: JwtPayload, notificationId: string) => {
  assertId(notificationId);
  const ownerId = inboxOwnerId(user);

  const row = await UserNotification.findOneAndUpdate(
    { userId: ownerId, notificationId, deletedAt: null },
    [
      {
        $set: {
          isRead: true,
          readAt: { $ifNull: ["$readAt", "$$NOW"] },
        },
      },
    ],
    { new: true }
  );
  if (!row) throw new ApiError(StatusCodes.NOT_FOUND, "Notification not found");

  const unreadCount = await emitInboxUpdate(ownerId, "read", notificationId);
  return { notificationId, unreadCount };
};

/** Hides one notification from this user. The notification stays in the database. */
const deleteSingleNotificationToDB = async (user: JwtPayload, notificationId: string) => {
  assertId(notificationId);
  const ownerId = inboxOwnerId(user);

  const row = await UserNotification.findOneAndUpdate(
    { userId: ownerId, notificationId, deletedAt: null },
    { $set: { deletedAt: new Date() } },
    { new: true }
  );
  if (!row) throw new ApiError(StatusCodes.NOT_FOUND, "Notification not found");

  const unreadCount = await emitInboxUpdate(ownerId, "delete", notificationId);
  return { notificationId, unreadCount };
};

/** Hides all of this user's notifications. Nothing is removed from the database. */
const deleteAllNotificationsToDB = async (user: JwtPayload) => {
  const ownerId = inboxOwnerId(user);
  await UserNotification.updateMany(
    { userId: ownerId, deletedAt: null },
    { $set: { deletedAt: new Date() } }
  );
  const unreadCount = await emitInboxUpdate(ownerId, "deleteAll");
  return { unreadCount };
};

const sendTestNotification = async (user: JwtPayload) => {
  await sendNotification({
    userIds: [user._id],
    title: "Test Notification",
    body: "This is a test notification.",
    type: NotificationType.SYSTEM,
  });
};

const sendSalesRepActiveTestNotification = async (user: JwtPayload) => {
  emitToUser(user._id, `salesActivation::${user._id.toString()}`, {
    status: "active",
  });
};

export const NotificationService = {
  getUserNotificationFromDB,
  readUserNotificationToDB,
  readSingleNotificationToDB,
  deleteSingleNotificationToDB,
  deleteAllNotificationsToDB,
  sendTestNotification,
  sendSalesRepActiveTestNotification,
  getUnreadNotificationCountFromDB,
};
