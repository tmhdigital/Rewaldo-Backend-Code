import { Types } from "mongoose";
import { User } from "../user/user.model";
import {
  OTP_MAX_ATTEMPTS,
  assertNoActiveOtp,
  consumeOtp,
  planOtpSend,
} from "../../../utils/otpGuard";

/*
 * OTP storage for existing users (forgot password, resend, verify email,
 * Google phone step, delete account), with the rules from utils/otpGuard.ts.
 */

export type UserOtpField = "emailOTP" | "phoneOTP";

type UserIdLike = Types.ObjectId | string;

/**
 * Issues a new code on the user's document and saves it (the caller sends
 * it). `extra` sets more authentication fields (isResetPassword, pendingPhone).
 * With a valid code it throws (`onCooldown: "error"`) or returns the seconds
 * left without a new code (`"silent"`).
 */
export const issueUserOtp = async (
  user: any,
  field: UserOtpField,
  onCooldown: "error" | "silent",
  extra: Record<string, unknown> = {}
): Promise<
  | { sent: false; retryAfterSeconds: number }
  | { sent: true; otp: number; retryAfterSeconds: number }
> => {
  const auth = user.authentication || {};
  const plan = planOtpSend(auth[field], auth);

  if (plan.cooldown) {
    if (onCooldown === "error") assertNoActiveOtp(plan);
    return { sent: false, retryAfterSeconds: plan.retryAfterSeconds };
  }

  user.authentication = auth;
  user.authentication[field] = { code: plan.otp, expireAt: plan.expireAt };
  user.authentication.otpAttempts = plan.counters.otpAttempts;
  user.authentication.otpSendCount = plan.counters.otpSendCount;
  user.authentication.otpWindowStart = plan.counters.otpWindowStart;
  Object.assign(user.authentication, extra);
  await user.save();

  return {
    sent: true,
    otp: plan.otp,
    retryAfterSeconds: Math.ceil((plan.expireAt.getTime() - Date.now()) / 1000),
  };
};

/**
 * Checks a user's code (max 5 attempts, counted atomically) and throws on
 * failure. On success the code is cleared and the attempt count reset.
 */
export const consumeUserOtp = async (
  user: any,
  field: UserOtpField,
  given: number | undefined
) => {
  const userId: UserIdLike = user._id;
  const clear = { [`authentication.${field}`]: { code: null, expireAt: null } };

  await consumeOtp({
    otp: user.authentication?.[field],
    given,
    reserve: async () => {
      const doc: any = await User.findOneAndUpdate(
        {
          _id: userId,
          "authentication.otpAttempts": { $not: { $gte: OTP_MAX_ATTEMPTS } },
        },
        { $inc: { "authentication.otpAttempts": 1 } },
        { new: true, projection: { "authentication.otpAttempts": 1 } }
      ).lean();
      return doc ? doc.authentication?.otpAttempts ?? 1 : null;
    },
    cancel: () => User.updateOne({ _id: userId }, { $set: clear }),
  });

  await User.updateOne(
    { _id: userId },
    { $set: { ...clear, "authentication.otpAttempts": 0 } }
  );
  if (user.authentication) {
    user.authentication[field] = { code: null, expireAt: null };
    user.authentication.otpAttempts = 0;
  }
};
