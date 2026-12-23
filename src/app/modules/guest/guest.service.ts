// Guest mode (browse without an account).
// Read-only data for guests. Member endpoints are NOT touched; these queries
// return only public merchant/promotion fields (no emails, phones, customers,
// revenue or wallet data).
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../errors/ApiErrors";
import { APPROVE_STATUS, USER_ROLES, USER_STATUS } from "../../../enums/user";
import { User } from "../user/user.model";
import { Promotion } from "../merchant/promotionMerchant/promotionMerchant.model";
import { PromotionService } from "../merchant/promotionMerchant/promotionMerchant.service";
import { Rating } from "../customer/rating/rating.model";
import { ContactService } from "../contactUs/contactUs.service";
import { AppFeedback } from "../appFeedback/appFeedback.model";
import { cacheDel, cacheGet, cacheSet } from "../../../utils/cache.util";
import { isValidPromotion } from "../../../shared/promotion/promotionFilter.util";

const GUEST_SEGMENT = "all_customer";
const DEFAULT_RADIUS_KM = 25;
const MAX_RADIUS_KM = 100;
const MAX_LIMIT = 50;
// Deep pages make MongoDB skip many documents; nobody scrolls 100 pages.
const MAX_PAGE = 100;
// Popular merchants scan every promotion: cached for everyone.
const POPULAR_CACHE_KEY = "guest:popular-merchants";
const POPULAR_CACHE_TTL = 5 * 60; // seconds

// Same rule customers see today: live merchants only.
const LIVE_MERCHANT_FILTER = {
  role: USER_ROLES.MERCHANT,
  verified: true,
  status: USER_STATUS.ACTIVE,
  approveStatus: { $nin: [APPROVE_STATUS.PENDING, APPROVE_STATUS.REJECTED] },
  isDeleted: { $ne: true },
};

// Public merchant fields only.
const MERCHANT_PUBLIC_FIELDS =
  "firstName businessName profile photo website address displayAddress city country service location";

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const str = (v: unknown, max = 100) =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : undefined;

const toInt = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback;
};

const toCoord = (v: unknown, limit: number) => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
};

const today = () => {
  const now = new Date();
  const dayMap = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return { now, todayDay: dayMap[now.getDay()] };
};

// Mirrors buildActivePromoDbFilter() for the "all_customer" segment.
const activeGuestPromoFilter = () => {
  const { now, todayDay } = today();
  return {
    status: "active",
    startDate: { $lte: now },
    endDate: { $gte: now },
    availableDays: { $in: ["all", todayDay] },
    customerSegment: { $in: [GUEST_SEGMENT] },
  };
};

const isLiveGuestPromo = (promo: any) => {
  const { now, todayDay } = today();
  return isValidPromotion(promo, now, todayDay, GUEST_SEGMENT);
};

const liveMerchantIds = async (ids: unknown[]) => {
  const live = await User.find({ _id: { $in: ids }, ...LIVE_MERCHANT_FILTER })
    .select("_id website")
    .lean();
  return new Map(live.map((m: any) => [m._id.toString(), m.website ?? null]));
};

const ratingsFor = async (field: "merchantId" | "promotionId", ids: unknown[]) => {
  if (!ids.length) return new Map<string, { avg: number; count: number }>();
  const agg = await Rating.aggregate([
    { $match: { [field]: { $in: ids } } },
    { $group: { _id: `$${field}`, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  return new Map(
    agg.map((r) => [r._id.toString(), { avg: Number(r.avg.toFixed(1)), count: r.count }])
  );
};

/* ================= MERCHANTS (A–Z, no distance) ================= */
const getMerchants = async (query: Record<string, unknown>) => {
  const page = toInt(query.page, 1, 1, MAX_PAGE);
  const limit = toInt(query.limit, 10, 1, MAX_LIMIT);
  const searchTerm = str(query.searchTerm);
  const service = str(query.service);
  const lat = toCoord(query.lat, 90);
  const lng = toCoord(query.lng, 180);
  const radius = toInt(query.radius, DEFAULT_RADIUS_KM, 1, MAX_RADIUS_KM);

  const base: Record<string, unknown> = { ...LIVE_MERCHANT_FILTER };
  if (service) {
    base.service = { $regex: escapeRegex(service), $options: "i" };
  }
  if (searchTerm) {
    const rx = { $regex: escapeRegex(searchTerm), $options: "i" };
    base.$or = [
      { businessName: rx },
      { firstName: rx },
      { service: rx },
      { address: rx },
      { displayAddress: rx },
      { city: rx },
    ];
  }

  const run = async (filter: Record<string, unknown>) => {
    const [rows, total] = await Promise.all([
      User.find(filter)
        .select(MERCHANT_PUBLIC_FIELDS)
        .collation({ locale: "en", strength: 2 })
        .sort({ businessName: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);
    return { rows, total };
  };

  // Location allowed -> merchants within the radius (MongoDB geo query,
  // no Google API). Nothing nearby -> fall back to all merchants, A–Z.
  let nearbyApplied = false;
  let result: { rows: any[]; total: number } | null = null;
  if (lat !== undefined && lng !== undefined) {
    const nearbyFilter = {
      ...base,
      location: { $geoWithin: { $centerSphere: [[lng, lat], radius / 6378.1] } },
    };
    // Check first (cheap, geo index) so the fallback does not run the
    // full list query twice when nothing is nearby.
    if (await User.exists(nearbyFilter)) {
      result = await run(nearbyFilter);
      nearbyApplied = true;
    }
  }
  if (!result) result = await run(base);

  const ratings = await ratingsFor(
    "merchantId",
    result.rows.map((m) => m._id)
  );

  const data = result.rows.map((m: any) => {
    const r = ratings.get(m._id.toString());
    return { ...m, isFavorite: false, rating: r?.avg ?? 0, ratingCount: r?.count ?? 0 };
  });

  return {
    data,
    nearbyApplied,
    pagination: {
      page,
      limit,
      total: result.total,
      totalPage: Math.ceil(result.total / limit),
    },
  };
};

/* ================= POPULAR MERCHANTS ================= */
// Same idea as /promo-merchant/popular-merchants, but live merchants only and
// without the merchant email.
const getPopularMerchants = async () => {
  // cache helpers never throw (no-op / null when Redis is down)
  const cached = await cacheGet<unknown[]>(POPULAR_CACHE_KEY);
  if (cached) return cached;
  const result = await Promotion.aggregate([
    { $group: { _id: "$merchantId", totalPromotions: { $sum: 1 } } },
    { $sort: { totalPromotions: -1 } },
    { $limit: 50 },
    {
      $lookup: {
        from: "users",
        let: { mid: "$_id" },
        as: "merchant",
        // let/pipeline form works on MongoDB 3.6+ (localField + pipeline needs 5.0)
        pipeline: [
          { $match: { $expr: { $eq: ["$_id", "$$mid"] }, ...LIVE_MERCHANT_FILTER } },
          { $project: { firstName: 1, businessName: 1, profile: 1 } },
        ],
      },
    },
    { $unwind: "$merchant" },
    { $limit: 20 },
    {
      $project: {
        _id: 1,
        totalPromotions: 1,
        firstName: "$merchant.firstName",
        businessName: "$merchant.businessName",
        profile: "$merchant.profile",
      },
    },
  ]);
  await cacheSet(POPULAR_CACHE_KEY, result, POPULAR_CACHE_TTL);
  return result;
};

/* ================= MERCHANT DETAILS ================= */
const getMerchantDetails = async (merchantId: string) => {
  const live = await User.exists({ _id: merchantId, ...LIVE_MERCHANT_FILTER });
  if (!live) throw new ApiError(StatusCodes.NOT_FOUND, "Merchant not found");
  // No userId -> "all_customer" promotions and digitalCard = null.
  return PromotionService.getDetailsOfMerchant(merchantId);
};

/* ================= PROMOTIONS ================= */
const shapePromotions = async (promos: any[]) => {
  const websites = await liveMerchantIds(
    Array.from(new Set(promos.map((p) => p.merchantId?.toString())))
  );
  const live = promos.filter(
    (p) => websites.has(p.merchantId?.toString()) && isLiveGuestPromo(p)
  );
  const ratings = await ratingsFor(
    "promotionId",
    live.map((p) => p._id)
  );
  return live.map((p) => {
    const r = ratings.get(p._id.toString());
    return {
      ...p,
      merchantWebsite: websites.get(p.merchantId.toString()) ?? null,
      source: "merchant",
      userSegment: GUEST_SEGMENT,
      averageRating: r?.avg ?? 0,
      totalRatings: r?.count ?? 0,
    };
  });
};

// Home "Special Promotions" for guests.
const getPromotions = async (query: Record<string, unknown>) => {
  const limit = toInt(query.limit, 10, 1, MAX_LIMIT);
  const promos = await Promotion.find(activeGuestPromoFilter())
    .sort({ createdAt: -1 })
    .limit(limit * 3) // some may belong to merchants that are not live
    .lean();
  return (await shapePromotions(promos)).slice(0, limit);
};

const getPromotionsByCategory = async (categoryName?: string) => {
  const name = str(categoryName);
  if (!name) throw new ApiError(StatusCodes.BAD_REQUEST, "Category required");
  // No userId -> the guest gets the "all_customer" promotions.
  const promos = await PromotionService.getPromotionsByUserCategory(name);
  return shapePromotions(promos);
};

const getPromotionById = async (id: string) => {
  const promo = await Promotion.findById(id).lean();
  if (!promo) throw new ApiError(StatusCodes.NOT_FOUND, "Promotion not found");
  const [shaped] = await shapePromotions([promo]);
  if (!shaped) throw new ApiError(StatusCodes.NOT_FOUND, "Promotion not found");
  return shaped;
};

/* ================= CONTACT US ================= */
const createContact = async (payload: {
  name: string;
  email: string;
  subject: string;
  message?: string;
}) => {
  const saved = await ContactService.createContact({ ...payload, isGuest: true });
  return { _id: saved._id };
};

/* ================= APP FEEDBACK ================= */
const createFeedback = async (payload: Record<string, any>) => {
  const created = await AppFeedback.create({
    isGuest: true,
    guestName: payload.guestName,
    guestEmail: payload.guestEmail,
    rating: payload.rating,
    category: payload.category,
    comment: payload.comment,
    appVersion: payload.appVersion,
    platform: payload.platform,
    deviceModel: payload.deviceModel,
  });
  // Same summary cache key the admin list uses (appFeedback.service.ts).
  await cacheDel("app-feedback:summary");
  return { _id: created._id };
};

export const GuestService = {
  getMerchants,
  getPopularMerchants,
  getMerchantDetails,
  getPromotions,
  getPromotionsByCategory,
  getPromotionById,
  createContact,
  createFeedback,
};
