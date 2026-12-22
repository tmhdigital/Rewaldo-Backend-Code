import { StatusCodes } from "http-status-codes";
import { Types } from "mongoose";
import ApiError from "../../../errors/ApiErrors";
import { AppFeedback } from "./appFeedback.model";
import { buildCreatedAtRange } from "./appFeedback.utils";
import { cacheDel, cacheGet, cacheSet } from "../../../utils/cache.util";
import {
  FEEDBACK_CATEGORY,
  FEEDBACK_PLATFORM,
  FEEDBACK_STATUS,
  IAppFeedback,
} from "./appFeedback.interface";

type CreatePayload = Pick<
  IAppFeedback,
  "rating" | "category" | "comment" | "appVersion" | "platform" | "deviceModel"
>;

const USER_FIELDS = "firstName lastName email phone";

type FeedbackSummary = {
  total: number;
  averageRating: number;
  newCount: number;
  bugCount: number;
};

// Summary cards are over ALL feedback; cached briefly so every list request
// doesn't scan the whole collection. Cleared on create / update.
const SUMMARY_CACHE_KEY = "app-feedback:summary";
const SUMMARY_CACHE_TTL = 60;

const computeSummary = async (): Promise<FeedbackSummary> => {
  const [total, newCount, bugCount, avgAgg] = await Promise.all([
    AppFeedback.estimatedDocumentCount(),
    AppFeedback.countDocuments({ status: FEEDBACK_STATUS.NEW }),
    AppFeedback.countDocuments({ category: FEEDBACK_CATEGORY.BUG }),
    AppFeedback.aggregate([
      { $group: { _id: null, averageRating: { $avg: "$rating" } } },
    ]),
  ]);
  const avg = avgAgg[0]?.averageRating;
  return {
    total,
    averageRating: avg ? Number(avg.toFixed(1)) : 0,
    newCount,
    bugCount,
  };
};

const getSummary = async (): Promise<FeedbackSummary> => {
  // cache helpers never throw (they no-op / return null when Redis is down)
  const cached = await cacheGet<FeedbackSummary>(SUMMARY_CACHE_KEY);
  if (cached) return cached;
  const summary = await computeSummary();
  await cacheSet(SUMMARY_CACHE_KEY, summary, SUMMARY_CACHE_TTL);
  return summary;
};

const createFeedback = async (userId: string, payload: CreatePayload) => {
  const created = await AppFeedback.create({
    ...payload,
    userId: new Types.ObjectId(userId),
  });
  await cacheDel(SUMMARY_CACHE_KEY);
  return created;
};

// Only whitelisted string values are used, so no Mongo operators can be injected.
const buildFilter = (query: Record<string, unknown>) => {
  const filter: Record<string, unknown> = {};
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

  const status = str(query.status);
  if (status) {
    if (!Object.values(FEEDBACK_STATUS).includes(status as FEEDBACK_STATUS)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid status filter");
    }
    filter.status = status;
  }

  const category = str(query.category);
  if (category) {
    if (!Object.values(FEEDBACK_CATEGORY).includes(category as FEEDBACK_CATEGORY)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid category filter");
    }
    filter.category = category;
  }

  const platform = str(query.platform);
  if (platform) {
    if (!Object.values(FEEDBACK_PLATFORM).includes(platform as FEEDBACK_PLATFORM)) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid platform filter");
    }
    filter.platform = platform;
  }

  const rating = Number(str(query.rating));
  if (Number.isInteger(rating) && rating >= 1 && rating <= 5) {
    filter.rating = rating;
  }

  // Guest mode: "guest" = feedback from people without an account
  const source = str(query.source);
  if (source === "guest") filter.isGuest = true;
  else if (source === "member") filter.isGuest = { $ne: true };

  const range = buildCreatedAtRange(str(query.from), str(query.to));
  if (Object.keys(range).length) filter.createdAt = range;

  return filter;
};

const getAllFeedback = async (query: Record<string, unknown>) => {
  const filter = buildFilter(query);
  const page = Math.max(Number(query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);

  const [feedback, total, summary] = await Promise.all([
    AppFeedback.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("userId", USER_FIELDS)
      .lean(),
    AppFeedback.countDocuments(filter),
    getSummary(),
  ]);

  return {
    data: { feedback, summary },
    pagination: { total, limit, page, totalPage: Math.ceil(total / limit) },
  };
};

const updateFeedback = async (
  id: string,
  payload: Partial<Pick<IAppFeedback, "status" | "adminNote">>
) => {
  const updated = await AppFeedback.findByIdAndUpdate(id, payload, {
    new: true,
    runValidators: true,
  })
    .populate("userId", USER_FIELDS)
    .lean();

  if (!updated) {
    throw new ApiError(StatusCodes.NOT_FOUND, "Feedback not found");
  }
  await cacheDel(SUMMARY_CACHE_KEY);
  return updated;
};

export const AppFeedbackService = {
  createFeedback,
  getAllFeedback,
  updateFeedback,
};
