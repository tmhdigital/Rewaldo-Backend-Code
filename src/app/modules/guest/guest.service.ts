// Guest mode (browse without an account).
// Browsing data plus Contact Us / App Feedback. Member endpoints are NOT
// touched; the queries return only public merchant/promotion fields (no
// emails, phones, customers, revenue or wallet data).
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../errors/ApiErrors";
import { APPROVE_STATUS, USER_ROLES, USER_STATUS } from "../../../enums/user";
import { User } from "../user/user.model";
import { Promotion } from "../merchant/promotionMerchant/promotionMerchant.model";
import {
  GUEST_PROMO_SEGMENT,
  PromotionService,
} from "../merchant/promotionMerchant/promotionMerchant.service";
import { Rating } from "../customer/rating/rating.model";
import { ContactService } from "../contactUs/contactUs.service";
import { AppFeedback } from "../appFeedback/appFeedback.model";
import { cacheDel, cacheGet, cacheSet } from "../../../utils/cache.util";
import { isValidPromotion } from "../../../shared/promotion/promotionFilter.util";
import {
  A_TO_Z_COLLATION,
  A_TO_Z_SORT,
  findNearestMerchants,
  toGeoPoint,
} from "../../../shared/merchantOrder";

const MAX_LIMIT = 50;
// Category screen: one page at a time (was the whole category at once).
const CATEGORY_DEFAULT_LIMIT = 20;
// Deep pages make MongoDB skip many documents; nobody scrolls 100 pages.
const MAX_PAGE = 100;
// Popular merchants scan every promotion: cached for everyone.
// v2: counts only live promotions (old cached lists are ignored)
const POPULAR_CACHE_KEY = "guest:popular-merchants:v2";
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
  "fullName businessName profile photo website address displayAddress city country service location";

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Null character (%00) removed: MongoDB $regex rejects it (was a 500).
const str = (v: unknown, max = 100) => {
  if (typeof v !== "string") return undefined;
  const clean = v.replace(/\0/g, "").trim();
  return clean !== "" ? clean.slice(0, max) : undefined;
};

const toInt = (v: unknown, fallback: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback;
};

const today = () => {
  const now = new Date();
  const dayMap = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return { now, todayDay: dayMap[now.getDay()] };
};

// Guests see what a NEW customer sees ("all_customer" + "new_customer"):
// after sign-up they are a new customer, so every promotion shown can be
// saved to the wallet. Returning / loyal / VIP promotions stay hidden.
// Mirrors buildActivePromoDbFilter(GUEST_PROMO_SEGMENT).
const activeGuestPromoFilter = () => {
  const { now, todayDay } = today();
  return {
    status: "active",
    startDate: { $lte: now },
    endDate: { $gte: now },
    availableDays: { $in: ["all", todayDay] },
    customerSegment: { $in: ["all_customer", GUEST_PROMO_SEGMENT] },
  };
};

// Same rules as above in JS.
const isLiveGuestPromo = (promo: any) => {
  const { now, todayDay } = today();
  return isValidPromotion(promo, now, todayDay, GUEST_PROMO_SEGMENT);
};

// Shared member functions: guest = new customer.
const GUEST_PROMO_OPTIONS = { guest: true };

// Only fields the app shows. Not sent: grossValue (merchant's business
// number), expiryDate, __v.
const PROMO_PUBLIC_FIELDS = [
  "_id",
  "cardId",
  "name",
  "customerSegment",
  "discountPercentage",
  "promotionType",
  "startDate",
  "endDate",
  "availableDays",
  "image",
  "status",
  "merchantId",
  "createdAt",
  "updatedAt",
] as const;

const publicPromo = (p: any) => {
  const out: Record<string, unknown> = {};
  for (const f of PROMO_PUBLIC_FIELDS) if (p?.[f] !== undefined) out[f] = p[f];
  return out;
};

// Only promotions of live merchants (lookup per promotion, so it can run
// before $limit: band merchants' promotions never take the visible slots).
const LIVE_MERCHANT_LOOKUP = [
  {
    $lookup: {
      from: "users",
      let: { mid: "$merchantId" },
      as: "liveMerchant",
      // let/pipeline form works on MongoDB 3.6+
      pipeline: [
        { $match: { $expr: { $eq: ["$_id", "$$mid"] }, ...LIVE_MERCHANT_FILTER } },
        { $project: { _id: 1 } },
      ],
    },
  },
  { $match: { "liveMerchant.0": { $exists: true } } },
  { $project: { liveMerchant: 0 } },
];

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

/* ================= MERCHANTS (all of them: nearest first, or A–Z) ================= */
const getMerchants = async (query: Record<string, unknown>) => {
  const page = toInt(query.page, 1, 1, MAX_PAGE);
  const limit = toInt(query.limit, 10, 1, MAX_LIMIT);
  const searchTerm = str(query.searchTerm);
  const service = str(query.service);
  // Phone location sent -> nearest first with distance. Not sent -> A–Z.
  const point = toGeoPoint(query.lat, query.lng);

  const base: Record<string, unknown> = { ...LIVE_MERCHANT_FILTER };
  if (service) {
    base.service = { $regex: escapeRegex(service), $options: "i" };
  }
  if (searchTerm) {
    const rx = { $regex: escapeRegex(searchTerm), $options: "i" };
    base.$or = [
      { businessName: rx },
      { fullName: rx },
      { service: rx },
      { address: rx },
      { displayAddress: rx },
      { city: rx },
    ];
  }

  let result: { rows: any[]; total: number };
  if (point) {
    result = await findNearestMerchants(
      base,
      point,
      page,
      limit,
      MERCHANT_PUBLIC_FIELDS
    );
  } else {
    const [rows, total] = await Promise.all([
      User.find(base)
        .select(MERCHANT_PUBLIC_FIELDS)
        .collation(A_TO_Z_COLLATION)
        .sort(A_TO_Z_SORT)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(base),
    ]);
    result = { rows, total };
  }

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
    sortedBy: point ? "nearest" : "a-z",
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
    // Count only promotions a guest can see right now (not expired / off).
    { $match: activeGuestPromoFilter() },
    { $group: { _id: "$merchantId", totalPromotions: { $sum: 1 } } },
    { $sort: { totalPromotions: -1, _id: 1 } },
    // No $limit before the live check: suspended / pending merchants with
    // many promotions must not push live merchants out of the top 20.
    {
      $lookup: {
        from: "users",
        let: { mid: "$_id" },
        as: "merchant",
        // let/pipeline form works on MongoDB 3.6+ (localField + pipeline needs 5.0)
        pipeline: [
          { $match: { $expr: { $eq: ["$_id", "$$mid"] }, ...LIVE_MERCHANT_FILTER } },
          { $project: { fullName: 1, businessName: 1, profile: 1 } },
        ],
      },
    },
    { $unwind: "$merchant" },
    { $limit: 20 },
    {
      $project: {
        _id: 1,
        totalPromotions: 1,
        fullName: "$merchant.fullName",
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
  // No userId -> digitalCard = null; promotions a new customer can save.
  const details = await PromotionService.getDetailsOfMerchant(
    merchantId,
    undefined,
    GUEST_PROMO_OPTIONS
  );
  return { ...details, promotions: details.promotions.map(publicPromo) };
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
      ...publicPromo(p),
      merchantWebsite: websites.get(p.merchantId.toString()) ?? null,
      source: "merchant",
      userSegment: GUEST_PROMO_SEGMENT,
      averageRating: r?.avg ?? 0,
      totalRatings: r?.count ?? 0,
    };
  });
};

// Home "Special Promotions" for guests. Live merchants are checked BEFORE
// the limit, so promotions of pending / suspended merchants cannot hide the
// good ones.
const getPromotions = async (query: Record<string, unknown>) => {
  const limit = toInt(query.limit, 10, 1, MAX_LIMIT);
  const promos = await Promotion.aggregate([
    { $match: activeGuestPromoFilter() },
    { $sort: { createdAt: -1, _id: -1 } },
    ...LIVE_MERCHANT_LOOKUP,
    { $limit: limit },
  ]);
  return (await shapePromotions(promos)).slice(0, limit);
};

// Category screen, one page at a time (newest first).
const getPromotionsByCategory = async (query: Record<string, unknown>) => {
  const name = str(query.categoryName);
  if (!name) throw new ApiError(StatusCodes.BAD_REQUEST, "Category required");
  const page = toInt(query.page, 1, 1, MAX_PAGE);
  const limit = toInt(query.limit, CATEGORY_DEFAULT_LIMIT, 1, MAX_LIMIT);

  // Same merchant match as the member category screen (exact service name,
  // any case), live merchants only.
  const merchants = await User.find({ service: name, ...LIVE_MERCHANT_FILTER })
    .collation({ locale: "en", strength: 2 })
    .select("_id")
    .lean();
  const filter = {
    merchantId: { $in: merchants.map((m: any) => m._id) },
    ...activeGuestPromoFilter(),
  };

  const [promos, total] = await Promise.all([
    Promotion.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Promotion.countDocuments(filter),
  ]);

  return {
    data: await shapePromotions(promos),
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) },
  };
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
