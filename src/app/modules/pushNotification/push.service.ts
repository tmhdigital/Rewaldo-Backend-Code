import { IPushPayload} from "./push.interface";

import { User } from "../user/user.model";
import { DigitalCard } from "../customer/digitalCard/digitalCard.model";
import { sendNotification } from "../../../helpers/notificationsHelper";
import {
  Notification,
  NotificationSource,
  NotificationType,
} from "../notification/notification.model";
import { logger } from "../../../shared/logger";
import { Sell } from "../merchant/merchantSellManagement/merchantSellManagement.model";
import { MerchantCustomer } from "../merchant/merchantCustomer/merchantCustomer.model";


const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exactCI = (value: string) => ({ $regex: `^${escapeRegex(value)}$`, $options: "i" });

/**
 * Admin push. Every matching user gets it in their notification list
 * (also users without a push token); users with a token also get the push.
 * The notification is saved once (see notificationsHelper.ts).
 */
const sendNotificationToAllUsers = async (
  payload: IPushPayload,
  adminId: string
) => {
  const { sendType, title, body, image } = payload;
  // "all" / empty means no filter. Tier is not used: users have no tier
  // field, so a tier filter matched nobody.
  const pick = (v?: string) =>
    typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "all"
      ? v.trim()
      : undefined;
  const country = pick(payload.country);
  const city = pick(payload.city);
  const subscriptionType = pick(payload.subscriptionType);
  const status = pick(payload.status);

  try {
    // Customers and merchants only (staff share their merchant's list;
    // admins are not an audience of admin pushes).
    const userFilter: any = {
      isDeleted: { $ne: true },
      role:
        sendType === "MERCHANT"
          ? "MERCHANT"
          : sendType === "USER"
            ? "USER"
            : { $in: ["USER", "MERCHANT"] },
    };

    // Same filters for All, Customers and Merchants
    if (country) userFilter.country = exactCI(country);
    if (city) userFilter.city = exactCI(city);
    if (subscriptionType) userFilter.subscription = exactCI(subscriptionType);
    if (status) userFilter.status = exactCI(status);

    const users = await User.find(userFilter).select("_id").lean();
    const userIds = users.map((u: any) => u._id);

    const result = await sendNotification({
      userIds,
      title,
      body,
      type: NotificationType.SYSTEM,
      metadata: { sentBy: adminId?.toString() },
      // Saved and sent in the push (Android + iOS) when given
      attachments: image ? [image] : [],
      source: NotificationSource.ADMIN_PUSH,
      createdBy: adminId,
      audience: { sendType, country, city, subscriptionType, status },
    });

    return {
      recipientCount: result?.recipientCount ?? 0,
      sentCount: result?.push.successCount ?? 0,
      failedCount: result?.push.failureCount ?? 0,
    };
  } catch (err) {
    logger.error("Admin push failed", err);
    // eslint-disable-next-line preserve-caught-error -- logged above; keep the old generic message
    throw new Error("Failed to send push notification");
  }
};

/** Admin push history (newest first). */
const getAdminPushHistory = async (query: Record<string, unknown>) => {
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  const filter = { source: NotificationSource.ADMIN_PUSH };

  const [data, total] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("createdBy", "firstName lastName email")
      .select("title body attachments audience recipientCount pushSuccessCount pushFailureCount createdBy createdAt")
      .lean(),
    Notification.countDocuments(filter),
  ]);

  return {
    data,
    pagination: { total, limit, page, totalPage: Math.ceil(total / limit) },
  };
};

const sendMerchantPromotion = async (payload: any, merchantId: string) => {
  const {
    title,
    message,
    image,
    target,
    filters,
    state,
    country,
    city,
    tier,
    subscriptionType,
  } = payload;



  let users: any[] = [];
  const allCustomer = filters?.segment === "all_customer";

  // ================= FETCH USERS =================
  if (allCustomer) {
    const cards = await DigitalCard.find({ merchantId })
      .populate("userId", "fcmToken location createdAt isVIP")
      .select("userId availablePoints")
      .lean();

    const userIds = cards.map((c: any) => c.userId?._id).filter(Boolean);

    const sells = await Sell.find({
      merchantId,
      userId: { $in: userIds },
      status: "completed",
    }).lean();

    const sellMap: Record<string, any[]> = {};
    sells.forEach((sell: any) => {
      const uid = sell.userId.toString();
      if (!sellMap[uid]) sellMap[uid] = [];
      sellMap[uid].push(sell);
    });

    const now = new Date();
    const last6Months = new Date(now.getTime() - 6 * 30 * 24 * 60 * 60 * 1000);
    const avgSpend = 1000;

    users = cards
      .map((c: any) => {
        const user = c.userId;
        if (!user) return null;

        const userId = user._id.toString();
        const userSells = sellMap[userId] || [];

        const totalSpend = userSells.reduce(
          (sum, s) => sum + (s.discountedBill || 0),
          0
        );

        const last6MonthsPurchases = userSells.filter(
          (s) => new Date(s.createdAt) >= last6Months
        ).length;

        let segment = "new_customer";
        if (last6MonthsPurchases >= 20 || totalSpend >= 3 * avgSpend)
          segment = "vip_customer";
        else if (last6MonthsPurchases >= 5 || totalSpend >= 1.5 * avgSpend)
          segment = "loyal_customer";
        else if (userSells.length >= 2)
          segment = "returning_customer";

        return {
          userId: user._id,
          fcmToken: user.fcmToken,
          location: user.location,
          availablePoints: c.availablePoints ?? 0,
          segment,
        };
      })
      .filter(Boolean);
  } else {
    const merchantCustomers = await MerchantCustomer.find({
      merchantId,
      segment: filters.segment,
    })
      .populate("customerId", "fcmToken location createdAt isVIP")
      .select("customerId points segment")
      .lean();

    users = merchantCustomers
      .map((mc: any) => {
        if (!mc.customerId) return null;

        return {
          userId: mc.customerId._id,
          fcmToken: mc.customerId.fcmToken,
          location: mc.customerId.location,
          availablePoints: mc.points ?? 0,
          segment: mc.segment,
        };
      })
      .filter(Boolean);
  }

  // ================= FILTER =================
  const merchantLocation = filters?.merchantLocation;

  // Customers without a push token are kept: they still get the promotion
  // in their notification list.
  const filtered = users.filter((u) => {
    if (
      target?.type === "points" &&
      filters?.minPoints !== undefined &&
      u.availablePoints < filters.minPoints
    ) {
      return false;
    }

    if (
      typeof filters?.radius === "number" &&
      merchantLocation?.coordinates &&
      u.location?.coordinates
    ) {
      const [lng1, lat1] = u.location.coordinates;
      const [lng2, lat2] = merchantLocation.coordinates;

      const distance = getDistanceFromLatLonInKm(
        lat1,
        lng1,
        lat2,
        lng2
      );

      if (distance > filters.radius) return false;
    }

    return true;
  });

  // ================= 🔥 FIX 1: REMOVE DUPLICATE USERS =================
  const userMap = new Map<string, any>();

  filtered.forEach((u) => {
    const key = u.userId.toString();
    if (!userMap.has(key)) {
      userMap.set(key, u);
    }
  });

  const uniqueUsers = Array.from(userMap.values());

  const finalUserIds = uniqueUsers.map((u) => u.userId);

  if (finalUserIds.length === 0) {
    return { sentCount: 0, failedCount: 0, message: "No users matched" };
  }

  // Saved once, sent live, pushed (image included when it is an https URL)
  const result = await sendNotification({
    userIds: finalUserIds,
    title,
    body: message,
    type: NotificationType.PROMOTION,
    metadata: { merchantId: merchantId.toString() },
    attachments: image ? [image] : [],
    source: NotificationSource.MERCHANT_PROMO,
    createdBy: merchantId,
  });

  const response = {
    successCount: result?.push.successCount ?? 0,
    failureCount: result?.push.failureCount ?? 0,
  };

  return {
    sentCount: response.successCount,
    failedCount: response.failureCount,
  };
};

function getDistanceFromLatLonInKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(deg2rad(lat1)) *
      Math.cos(deg2rad(lat2)) *
      Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function deg2rad(deg: number) {
  return deg * (Math.PI / 180);
}






export const PushService = {
  sendNotificationToAllUsers,
  getAdminPushHistory,
  sendMerchantPromotion
  // getAllPushesFromDB,
};
