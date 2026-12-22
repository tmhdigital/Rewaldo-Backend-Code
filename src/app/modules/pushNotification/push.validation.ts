import { StatusCodes } from "http-status-codes";
import { z, ZodTypeAny } from "zod";
import ApiError from "../../../errors/ApiErrors";

/**
 * Length limits keep every push under FCM's 4 KB payload limit, also for
 * Urdu text (up to 3 bytes per character).
 */
export const PUSH_TITLE_MAX = 100;
export const PUSH_BODY_MAX = 1000;

export const MERCHANT_PUSH_SEGMENTS = [
  "new_customer",
  "returning_customer",
  "loyal_customer",
  "vip_customer",
  "all_customer",
] as const;

const optionalText = z.string().trim().max(100).optional();

const requiredText = (label: string, max: number) =>
  z
    .string({
      required_error: `${label} is required`,
      invalid_type_error: `${label} must be text`,
    })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

const optionalNumber = (label: string) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a number` })
    .refine(Number.isFinite, `${label} must be a number`)
    .optional();

/** POST /push-notification/admin/notify (form-data text fields). */
export const adminPushSchema = z.object({
  // "all" / empty means everyone, like before
  sendType: z.preprocess(
    (v) => (typeof v === "string" && v.trim() ? v.trim().toUpperCase() : undefined),
    z
      .enum(["ALL", "MERCHANT", "USER"], {
        errorMap: () => ({ message: "sendType must be ALL, USER or MERCHANT" }),
      })
      .default("ALL")
  ),
  title: requiredText("Title", PUSH_TITLE_MAX),
  body: requiredText("Body", PUSH_BODY_MAX),
  country: optionalText,
  city: optionalText,
  subscriptionType: optionalText,
  status: optionalText,
});

/** POST /push-notification/merchant/notify (the JSON in the "data" field). */
export const merchantPushSchema = z.object({
  title: z
    .string()
    .trim()
    .max(PUSH_TITLE_MAX, `Title must be at most ${PUSH_TITLE_MAX} characters`)
    .optional(),
  message: requiredText("Message", PUSH_BODY_MAX),
  image: z.string().trim().max(2048).optional(),
  lat: optionalNumber("lat").refine(
    (v) => v === undefined || (v >= -90 && v <= 90),
    "lat must be between -90 and 90"
  ),
  lng: optionalNumber("lng").refine(
    (v) => v === undefined || (v >= -180 && v <= 180),
    "lng must be between -180 and 180"
  ),
  minPoints: optionalNumber("minPoints").refine(
    (v) => v === undefined || v >= 0,
    "minPoints cannot be negative"
  ),
  radius: optionalNumber("radius").refine(
    (v) => v === undefined || v >= 0,
    "radius cannot be negative"
  ),
  segment: z
    .enum(MERCHANT_PUSH_SEGMENTS, {
      errorMap: () => ({
        message: `segment must be one of: ${MERCHANT_PUSH_SEGMENTS.join(", ")}`,
      }),
    })
    .optional(),
  state: optionalText,
  country: optionalText,
  city: optionalText,
  tier: optionalText,
  subscriptionType: optionalText,
});

export type AdminPushInput = z.infer<typeof adminPushSchema>;
export type MerchantPushInput = z.infer<typeof merchantPushSchema>;

/** Validates or throws a 400 that names the field. Unknown fields are dropped. */
export const parsePushInput = <S extends ZodTypeAny>(
  schema: S,
  data: unknown
): z.infer<S> => {
  const parsed = schema.safeParse(data ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.join(".");
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      field ? `${field}: ${issue.message}` : issue?.message || "Invalid input"
    );
  }
  return parsed.data;
};
