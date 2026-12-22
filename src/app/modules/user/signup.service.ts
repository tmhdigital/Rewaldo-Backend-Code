import bcrypt from "bcrypt";
import { StatusCodes } from "http-status-codes";
import config from "../../../config";
import ApiError from "../../../errors/ApiErrors";
import { APPROVE_STATUS, USER_ROLES, USER_STATUS } from "../../../enums/user";
import { sendOtp } from "../../../config/veevoTechOtp";
import { emailHelper } from "../../../helpers/emailHelper";
import { emailTemplate } from "../../../shared/emailTemplate";
import { sendNotification } from "../../../helpers/notificationsHelper";
import { logger } from "../../../shared/logger";
import { createUniqueReferralId } from "../../../utils/generateReferralId";
import {
  OTP_MAX_ATTEMPTS,
  assertNoActiveOtp,
  consumeOtp,
  otpSecondsLeft,
  otpWaitMessage,
  planOtpSend,
} from "../../../utils/otpGuard";
import { NotificationType } from "../notification/notification.model";
import { applyReferralToUser } from "./applyReferral";
import { CreateUserPayload, IUser } from "./user.interface";
import { User } from "./user.model";
import { generateCustomUserId } from "./user.utils";
import { IPendingSignup, PendingSignup } from "./pendingSignup.model";

/*
 * Email/phone signup in two steps:
 *  1. startSignupToDB: details + hashed password go to PendingSignup and an
 *     OTP is sent. Nothing is written to `users`.
 *  2. completeSignupFromPending (called by verify-otp): the `users` row is
 *     created only after the OTP is verified.
 */

const USER_EXISTS = "User Already Exist";

const normalizeEmail = (email?: string | null) =>
  email ? email.trim().toLowerCase() : undefined;
const normalizePhone = (phone?: string | null) =>
  phone ? phone.trim() : undefined;

const identityFilter = (email?: string, phone?: string) => {
  const or: Record<string, string>[] = [];
  if (email) or.push({ email });
  if (phone) or.push({ phone });
  return or;
};

/** A verified (or deleted) account already owns this email or phone. */
const assertNoLiveAccount = async (email?: string, phone?: string) => {
  const or = identityFilter(email, phone);
  if (!or.length) return;
  const taken = await User.exists({
    $or: or,
    $and: [{ $or: [{ verified: true }, { isDeleted: true }] }],
  });
  if (taken) {
    throw new ApiError(StatusCodes.BAD_REQUEST, USER_EXISTS);
  }
};

/** Sends the same code by SMS and email, in the background. */
const deliverSignupOtp = (
  pending: Pick<IPendingSignup, "firstName" | "email" | "phone">,
  otp: number
) => {
  if (pending.email) {
    const template = emailTemplate.createAccount({
      name: pending.firstName || "User",
      otp,
      email: pending.email,
    });
    emailHelper
      .sendEmail(template)
      .catch((error) => logger.error("Failed to send signup email OTP", error));
  }
  if (pending.phone) {
    sendOtp(pending.phone, otp.toString()).catch((error) =>
      logger.error("Failed to send signup SMS OTP", error)
    );
  }
};

/** The pending signup this identifier (email or phone) belongs to, if any. */
export const findPendingSignup = async (identifier: string) => {
  const value = identifier.trim();
  const query = value.includes("@")
    ? { email: value.toLowerCase() }
    : { phone: value };
  return PendingSignup.findOne(query)
    .sort({ updatedAt: -1 })
    .select("+password +otpCode");
};

export type SignupStartResult = {
  email?: string;
  phone?: string;
  role: string;
  retryAfterSeconds: number;
};

/** Step 1: keep the details in PendingSignup and send an OTP. */
export const startSignupToDB = async (
  payload: CreateUserPayload
): Promise<SignupStartResult> => {
  const email = normalizeEmail(payload.email);
  const phone = normalizePhone(payload.phone);
  // Required by createUserZodSchema
  const password = String(payload.password ?? "");
  const firstName = String(payload.firstName ?? "");

  await assertNoLiveAccount(email, phone);

  if (payload.referredId) {
    const referrer = await User.exists({ referenceId: payload.referredId.trim() });
    if (!referrer) {
      throw new ApiError(StatusCodes.BAD_REQUEST, "Referred Id Invalid!");
    }
  }

  const or = identityFilter(email, phone);
  const existing = await PendingSignup.find({ $or: or })
    .sort({ updatedAt: -1 })
    .select("+password +otpCode");

  // Pending signups with this email or phone whose code is still valid. While
  // one is valid no new code is sent and nobody can change or replace it:
  // only the same person (same email, phone, role and password) may go on
  // with that code (user went back and signed up again).
  const active = existing
    .map((p) => ({ p, secondsLeft: otpSecondsLeft({ code: p.otpCode, expireAt: p.otpExpireAt }) }))
    .filter((a) => a.secondsLeft > 0);

  if (active.length) {
    const wait = Math.max(...active.map((a) => a.secondsLeft));
    const only = active.length === 1 ? active[0] : null;
    const samePerson =
      !!only &&
      only.p.email === email &&
      only.p.phone === phone &&
      only.p.role === payload.role &&
      (await bcrypt.compare(password, only.p.password));
    if (!only || !samePerson) {
      throw new ApiError(StatusCodes.BAD_REQUEST, otpWaitMessage(wait));
    }
    const current = only.p;
    current.firstName = firstName;
    current.lastName = payload.lastName;
    current.country = payload.country;
    current.city = payload.city;
    current.referredId = payload.referredId?.trim();
    await current.save();
    return { email, phone, role: current.role, retryAfterSeconds: only.secondsLeft };
  }

  // The 24 h send limit follows the email/phone, so carry the counters over
  const counterSource = existing.reduce<IPendingSignup | null>(
    (best, p) => (!best || (p.otpSendCount ?? 0) > (best.otpSendCount ?? 0) ? p : best),
    null
  );
  // No valid code at this point, so this only applies the 24 h send limit
  const plan = planOtpSend(null, counterSource);
  if (plan.cooldown) throw new ApiError(StatusCodes.BAD_REQUEST, otpWaitMessage(plan.retryAfterSeconds));

  // Old pending records with this email or phone are replaced
  if (existing.length) {
    await PendingSignup.deleteMany({ _id: { $in: existing.map((p) => p._id) } });
  }

  const passwordHash = await bcrypt.hash(password, Number(config.bcrypt_salt_rounds));

  const pending = await PendingSignup.create({
    firstName,
    lastName: payload.lastName,
    email,
    phone,
    password: passwordHash,
    role: payload.role,
    country: payload.country,
    city: payload.city,
    referredId: payload.referredId?.trim(),
    otpCode: plan.otp,
    otpExpireAt: plan.expireAt,
    ...plan.counters,
  });

  deliverSignupOtp(pending, plan.otp);

  return {
    email,
    phone,
    role: pending.role,
    retryAfterSeconds: Math.ceil((plan.expireAt.getTime() - Date.now()) / 1000),
  };
};

/**
 * Resend for a pending signup (resend-otp, and forgot-password which the
 * merchant app uses as "resend"). With a valid code it either throws
 * (`onCooldown: "error"`) or returns the seconds left without sending.
 */
export const resendPendingSignupOtp = async (
  pending: IPendingSignup,
  onCooldown: "error" | "silent"
) => {
  const plan = planOtpSend(
    { code: pending.otpCode, expireAt: pending.otpExpireAt },
    pending
  );
  if (plan.cooldown) {
    if (onCooldown === "error") assertNoActiveOtp(plan);
    return { retryAfterSeconds: plan.retryAfterSeconds, sent: false };
  }

  pending.otpCode = plan.otp;
  pending.otpExpireAt = plan.expireAt;
  pending.otpAttempts = plan.counters.otpAttempts;
  pending.otpSendCount = plan.counters.otpSendCount;
  pending.otpWindowStart = plan.counters.otpWindowStart;
  await pending.save();

  deliverSignupOtp(pending, plan.otp);

  return {
    retryAfterSeconds: Math.ceil((plan.expireAt.getTime() - Date.now()) / 1000),
    sent: true,
  };
};

/** Checks a pending signup's code (max 5 attempts, counted atomically). */
export const consumePendingSignupOtp = async (
  pending: IPendingSignup,
  given: number | undefined
) => {
  await consumeOtp({
    otp: { code: pending.otpCode, expireAt: pending.otpExpireAt },
    given,
    reserve: async () => {
      const doc = await PendingSignup.findOneAndUpdate(
        { _id: pending._id, otpAttempts: { $lt: OTP_MAX_ATTEMPTS } },
        { $inc: { otpAttempts: 1 } },
        { new: true }
      ).lean();
      return doc ? doc.otpAttempts : null;
    },
    cancel: () =>
      PendingSignup.updateOne(
        { _id: pending._id },
        { $set: { otpCode: null, otpExpireAt: null } }
      ),
  });
};

/**
 * Step 2 (OTP already checked): create the real user, apply the referral,
 * notify the Super Admin and remove the pending record.
 */
export const completeSignupFromPending = async (
  pending: IPendingSignup
): Promise<{ user: IUser; referralApplied: boolean }> => {
  const email = pending.email || undefined;
  const phone = pending.phone || undefined;

  // Someone may have registered this email/phone while the code was pending
  try {
    await assertNoLiveAccount(email, phone);
  } catch (error) {
    await PendingSignup.deleteOne({ _id: pending._id });
    throw error;
  }

  // Unverified leftovers from the old signup flow (they could never log in)
  // give up this email/phone, so the unique indexes do not block the new user.
  // The records themselves are kept.
  const or = identityFilter(email, phone);
  const leftovers = await User.find({ $or: or, verified: { $ne: true } })
    .select("email phone")
    .lean();
  for (const old of leftovers) {
    const unset: Record<string, 1> = {};
    if (email && old.email === email) unset.email = 1;
    if (phone && old.phone === phone) unset.phone = 1;
    if (Object.keys(unset).length) {
      await User.updateOne({ _id: old._id }, { $unset: unset });
    }
  }

  const isMerchant = pending.role === USER_ROLES.MERCHANT;
  const [referenceId, customUserId] = await Promise.all([
    createUniqueReferralId(),
    generateCustomUserId(pending.role),
  ]);

  const doc = new User({
    firstName: pending.firstName,
    lastName: pending.lastName,
    email,
    phone,
    password: pending.password, // already a bcrypt hash
    role: pending.role,
    country: pending.country,
    city: pending.city,
    referenceId,
    customUserId,
    verified: true,
    status: isMerchant ? USER_STATUS.INACTIVE : USER_STATUS.ACTIVE,
    ...(isMerchant && { approveStatus: APPROVE_STATUS.PENDING }),
  });
  doc.$locals.passwordAlreadyHashed = true;
  let user: IUser;
  try {
    user = (await doc.save()) as unknown as IUser;
  } catch (error: any) {
    // Same code verified twice at once: the second request hits the unique index
    if (error?.code === 11000) {
      throw new ApiError(StatusCodes.BAD_REQUEST, USER_EXISTS);
    }
    throw error;
  }

  await PendingSignup.deleteOne({ _id: pending._id });

  let referralApplied = false;
  if (pending.referredId) {
    try {
      await applyReferralToUser(user._id!, pending.referredId);
      referralApplied = true;
    } catch (error) {
      // An invalid referral must not undo a verified signup
      logger.error("Failed to apply referral after signup", error);
    }
  }

  const superAdmin = await User.findOne({ role: USER_ROLES.SUPER_ADMIN }).select("_id");
  if (superAdmin) {
    // Not awaited (signup should not wait for it). The .catch matters: an
    // unhandled rejection here would stop the whole PM2 worker (server.ts).
    sendNotification({
      userIds: [superAdmin._id.toString()],
      title: "A new user has registered",
      body: `User ${user.firstName} has registered with the role ${user.role}.`,
      type: NotificationType.SYSTEM,
    }).catch((err) => logger.error("Signup admin notification failed", err));
  }

  return { user, referralApplied };
};
