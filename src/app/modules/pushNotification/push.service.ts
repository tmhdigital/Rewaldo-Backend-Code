import { StatusCodes } from "http-status-codes";
import { IPushPayload } from "./push.interface";

import { User } from "../user/user.model";
import { DigitalCard } from "../customer/digitalCard/digitalCard.model";
import { sendNotificationStrict } from "../../../helpers/notificationsHelper";
import {
  Notification,
  NotificationSource,
  NotificationType,
} from "../notification/notification.model";
import { logger } from "../../../shared/logger";
import { MerchantCustomer } from "../merchant/merchantCustomer/merchantCustomer.model";
import ApiError from "../../../errors/ApiErrors";
import config from "../../../config";
import {
  claimPush,
  pushDedupeKey,
  releasePush,
  PUSH_DUPLICATE_WINDOW_SECONDS,
} from "../../../helpers/pushDedupe";
import { notificationLink } from "../../../shared/notificationLink";

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const exactCI = (value: string) => ({ $regex: `^${escapeRegex(value)}$`, $options: "i" });

const duplicateError = () =>
  new ApiError(
    StatusCodes.CONFLICT,
    `This notification was just sent. The same notification can be sent again after ${Math.ceil(
      PUSH_DUPLICATE_WINDOW_SECONDS / 60
    )} minutes.`
  );

const hostOf = (url?: string) => {
  if (!url) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).host.toLowerCase();
  } catch {
    return undefined;
  }
};

/**
 * Hosts our own uploads are served from (DigitalOcean Spaces CDN and the
 * bucket's origin). A merchant may only use an image link from these.
 */
const trustedImageHosts = () => {
  const hosts = new Set<string>();
  const cdn = hostOf(config.spaces?.cdnUrl);
  if (cdn) hosts.add(cdn);
  const endpoint = hostOf(config.spaces?.endpoint);
  if (endpoint && config.spaces?.bucket) {
    hosts.add(`${config.spaces.bucket}.${endpoint}`.toLowerCase());
  }
  return hosts;
};

/** Returns the link when it is an https link to our own uploads, else undefined. */
export const trustedPushImage = (url?: string | null) => {
  if (typeof url !== "string" || !/^https:\/\//i.test(url.trim())) return undefined;
  const host = hostOf(url.trim());
  return host && trustedImageHosts().has(host) ? url.trim() : undefined;
};

/**
 * Admin push. Every matching user gets it in their notification list
 * (also users without a push token); users with a token also get the push.
 * The notification is saved once and delivered in the background queue
 * (see notificationsHelper.ts / notificationQueue.ts).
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

  // Same admin + same content + same audience within a few minutes = duplicate
  const dedupeKey = pushDedupeKey({
    kind: "admin",
    adminId: adminId?.toString(),
    sendType,
    title,
    body,
    image,
    country,
    city,
    subscriptionType,
    status,
  });
  if (!(await claimPush(dedupeKey))) throw duplicateError();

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

    const result = await sendNotificationStrict({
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

    // Nobody matched: nothing was sent, so the same push may be retried
    if (!result) await releasePush(dedupeKey);

    return {
      recipientCount: result?.recipientCount ?? 0,
      // When queued, the real counts appear in the push history as the
      // background worker sends.
      sentCount: result?.push.successCount ?? 0,
      failedCount: result?.push.failureCount ?? 0,
      queued: result?.queued ?? false,
    };
  } catch (err) {
    await releasePush(dedupeKey);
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
      .populate("createdBy", "fullName email")
      .select("title body attachments audience recipientCount pushSuccessCount pushFailureCount createdBy createdAt")
      .lean(),
    Notification.countDocuments(filter),
  ]);

  return {
    data,
    pagination: { total, limit, page, totalPage: Math.ceil(total / limit) },
  };
};

/** True when the user has a real saved location (not missing, not the [0,0] default). */
const hasRealLocation = (location: any) => {
  const coords = location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return false;
  const [lng, lat] = coords.map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  return !(lng === 0 && lat === 0);
};

/**
 * @param merchantId the owner's id (also when a staff member sends)
 * @param sentBy     the id of the user who pressed send (owner or staff)
 */
const sendMerchantPromotion = async (
  payload: any,
  merchantId: string,
  sentBy?: string
) => {
  const { title, message, image, target, filters } = payload;

  // Same merchant + same content + same filters within a few minutes = duplicate
  const dedupeKey = pushDedupeKey({
    kind: "merchant",
    merchantId: merchantId?.toString(),
    title,
    message,
    image,
    segment: filters?.segment,
    minPoints: filters?.minPoints,
    radius: Number.isFinite(filters?.radius) ? filters.radius : "any",
    location: filters?.merchantLocation?.coordinates ?? null,
  });
  if (!(await claimPush(dedupeKey))) throw duplicateError();

  try {
    let users: { userId: any; location: any; availablePoints: number }[] = [];
    const allCustomer = filters?.segment === "all_customer";

    // ================= FETCH USERS =================
    if (allCustomer) {
      // Every customer with this merchant's card. (Only points and location
      // are used below, so no sales are loaded.)
      const cards = await DigitalCard.find({ merchantId })
        .populate("userId", "location")
        .select("userId availablePoints")
        .lean();

      users = cards
        .filter((c: any) => c.userId)
        .map((c: any) => ({
          userId: c.userId._id,
          location: c.userId.location,
          availablePoints: c.availablePoints ?? 0,
        }));
    } else {
      const merchantCustomers = await MerchantCustomer.find({
        merchantId,
        segment: filters.segment,
      })
        .populate("customerId", "location")
        .select("customerId points segment")
        .lean();

      users = merchantCustomers
        .filter((mc: any) => mc.customerId)
        .map((mc: any) => ({
          userId: mc.customerId._id,
          location: mc.customerId.location,
          availablePoints: mc.points ?? 0,
        }));
    }

    // ================= FILTER =================
    const merchantLocation = filters?.merchantLocation;
    const radius = Number(filters?.radius);
    const radiusActive =
      Number.isFinite(radius) && radius > 0 && hasRealLocation(merchantLocation);

    // Customers without a push token are kept: they still get the promotion
    // in their notification list.
    const filtered = users.filter((u) => {
      if (
        target?.type === "points" &&
        Number.isFinite(filters?.minPoints) &&
        u.availablePoints < filters.minPoints
      ) {
        return false;
      }

      if (radiusActive) {
        // Unknown location: we cannot say the customer is nearby
        if (!hasRealLocation(u.location)) return false;

        const [lng1, lat1] = u.location.coordinates;
        const [lng2, lat2] = merchantLocation.coordinates;
        if (getDistanceFromLatLonInKm(lat1, lng1, lat2, lng2) > radius) return false;
      }

      return true;
    });

    // ================= REMOVE DUPLICATE USERS =================
    const finalUserIds = Array.from(
      new Map(filtered.map((u) => [u.userId.toString(), u.userId])).values()
    );

    if (finalUserIds.length === 0) {
      await releasePush(dedupeKey);
      return { sentCount: 0, failedCount: 0, message: "No users matched" };
    }

    // Saved once, then delivered in the background (image included when it
    // is an https URL)
    const result = await sendNotificationStrict({
      userIds: finalUserIds,
      title,
      body: message,
      type: NotificationType.PROMOTION,
      metadata: notificationLink.merchant(merchantId),
      attachments: image ? [image] : [],
      source: NotificationSource.MERCHANT_PROMO,
      // Who pressed send (owner or staff). Stored only, never sent to
      // customers; the owner is in metadata.merchantId.
      createdBy: sentBy || merchantId,
    });

    return {
      sentCount: result?.push.successCount ?? 0,
      failedCount: result?.push.failureCount ?? 0,
      recipientCount: result?.recipientCount ?? 0,
      queued: result?.queued ?? false,
    };
  } catch (err) {
    await releasePush(dedupeKey);
    throw err;
  }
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
  sendMerchantPromotion,
};
