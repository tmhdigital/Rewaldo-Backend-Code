import { StatusCodes } from "http-status-codes";
import ApiError from "../errors/ApiErrors";
import generateOTP from "./generateOTP";

/**
 * Shared OTP rules for every OTP flow (signup, forgot password, resend,
 * verify email, Google phone step, delete account):
 *  - a code is valid for 3 minutes, and no new code is issued while it is valid
 *  - 5 wrong attempts cancel the code
 *  - at most 5 codes per identifier in 24 hours
 */
export const OTP_TTL_MS = 3 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS = 5;
export const OTP_SEND_WINDOW_MS = 24 * 60 * 60 * 1000;

export type OtpCode = { code?: number | null; expireAt?: Date | null } | null | undefined;

export type OtpCounters = {
  otpAttempts?: number;
  otpSendCount?: number;
  otpWindowStart?: Date | null;
};

/** Seconds left on a code that can still be used; 0 when there is none. */
export const otpSecondsLeft = (otp: OtpCode, now = Date.now()): number => {
  if (!otp?.code || !otp.expireAt) return 0;
  const ms = new Date(otp.expireAt).getTime() - now;
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
};

export type OtpSendPlan =
  | { cooldown: true; retryAfterSeconds: number }
  | {
      cooldown: false;
      otp: number;
      expireAt: Date;
      counters: Required<OtpCounters>;
    };

/**
 * Decides whether a new code may be sent.
 * - A valid code exists: returns the seconds left and no new code (cooldown).
 * - The 24 h send limit is used up: throws.
 * - Otherwise: a new code, its expiry and the updated counters to save.
 */
export const planOtpSend = (
  active: OtpCode,
  counters: OtpCounters | null | undefined,
  now = Date.now()
): OtpSendPlan => {
  const secondsLeft = otpSecondsLeft(active, now);
  if (secondsLeft > 0) {
    return { cooldown: true, retryAfterSeconds: secondsLeft };
  }

  const windowStart = counters?.otpWindowStart
    ? new Date(counters.otpWindowStart).getTime()
    : 0;
  const windowOpen = windowStart && now - windowStart < OTP_SEND_WINDOW_MS;
  const sendCount = windowOpen ? counters?.otpSendCount ?? 0 : 0;

  if (sendCount >= OTP_MAX_SENDS) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Too many code requests. Please try again later."
    );
  }

  return {
    cooldown: false,
    otp: generateOTP(),
    expireAt: new Date(now + OTP_TTL_MS),
    counters: {
      otpAttempts: 0,
      otpSendCount: sendCount + 1,
      otpWindowStart: windowOpen ? new Date(windowStart) : new Date(now),
    },
  };
};

export const otpWaitMessage = (seconds: number) =>
  `Please wait ${seconds} seconds before requesting a new code.`;

/** Throws when a valid code exists (used where the app expects an error). */
export const assertNoActiveOtp = (plan: OtpSendPlan) => {
  if (plan.cooldown) {
    throw new ApiError(StatusCodes.BAD_REQUEST, otpWaitMessage(plan.retryAfterSeconds));
  }
};

export const OTP_MESSAGES = {
  none: "Please request a new code.",
  expired: "OTP already expired, request new one",
  wrong: "You provided wrong OTP",
  locked: "Too many wrong attempts. Please request a new code.",
};

/**
 * Checks a code and counts the attempt. `reserve` must add 1 to the attempt
 * count atomically and return the new count, or null when 5 attempts are
 * already used, so parallel requests cannot get more than 5 guesses.
 * `cancel` clears the code. Throws on any failure; on success the caller
 * clears the code and resets the count.
 */
export const consumeOtp = async (opts: {
  otp: OtpCode;
  given: number | undefined;
  reserve: () => Promise<number | null>;
  cancel: () => Promise<unknown>;
  now?: number;
}): Promise<void> => {
  const { otp, given } = opts;
  const now = opts.now ?? Date.now();

  if (!otp?.code || !otp.expireAt) {
    throw new ApiError(StatusCodes.BAD_REQUEST, OTP_MESSAGES.none);
  }
  if (new Date(otp.expireAt).getTime() < now) {
    throw new ApiError(StatusCodes.BAD_REQUEST, OTP_MESSAGES.expired);
  }

  const attempts = await opts.reserve();
  if (attempts === null) {
    await opts.cancel();
    throw new ApiError(StatusCodes.BAD_REQUEST, OTP_MESSAGES.locked);
  }

  if (!given || otp.code !== given) {
    if (attempts >= OTP_MAX_ATTEMPTS) {
      await opts.cancel();
      throw new ApiError(StatusCodes.BAD_REQUEST, OTP_MESSAGES.locked);
    }
    throw new ApiError(StatusCodes.BAD_REQUEST, OTP_MESSAGES.wrong);
  }
};
