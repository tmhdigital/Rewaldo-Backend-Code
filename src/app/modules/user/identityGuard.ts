import { Types } from "mongoose";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../errors/ApiErrors";
import { User } from "./user.model";

/*
 * "Already exists" check for accounts created or edited from the admin and
 * merchant dashboards (and create-admin).
 *
 * - An email/phone owned by a verified or deleted account → clear 400 error
 *   ("Email already exists" / "Phone number already exists").
 * - An email/phone held only by an UNVERIFIED leftover of the old signup
 *   flow (the OTP was never entered, the account could never log in) is
 *   released from that record so the new account can use it. The leftover
 *   record itself is kept (same rule as the OTP signup).
 * - Email is compared lowercase (the model saves it lowercase), so
 *   "Ali@Mail.com" and "ali@mail.com" are the same email.
 */

export const EMAIL_EXISTS = "Email already exists";
export const PHONE_EXISTS = "Phone number already exists";

export const normalizeEmail = (email: unknown) =>
  typeof email === "string" && email.trim() ? email.trim().toLowerCase() : undefined;

export const normalizePhone = (phone: unknown) =>
  typeof phone === "string" && phone.trim() ? phone.trim() : undefined;

/**
 * Throws if the email or phone belongs to another live account; frees them
 * from unverified leftovers. `excludeUserId` is the account being edited.
 * Returns the normalized values to save.
 */
export const assertEmailPhoneAvailable = async (opts: {
  email?: unknown;
  phone?: unknown;
  excludeUserId?: Types.ObjectId | string;
}): Promise<{ email?: string; phone?: string }> => {
  const email = normalizeEmail(opts.email);
  const phone = normalizePhone(opts.phone);

  const or: Record<string, string>[] = [];
  if (email) or.push({ email });
  if (phone) or.push({ phone });
  if (!or.length) return { email, phone };

  const filter: Record<string, unknown> = { $or: or };
  if (opts.excludeUserId) filter._id = { $ne: opts.excludeUserId };

  const owners = await User.find(filter)
    .select("email phone verified isDeleted")
    .lean();

  const live = owners.filter((u) => u.verified === true || u.isDeleted === true);
  if (email && live.some((u) => u.email === email)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, EMAIL_EXISTS);
  }
  if (phone && live.some((u) => u.phone === phone)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, PHONE_EXISTS);
  }

  // Only unverified leftovers are left: they give up this email/phone
  for (const old of owners) {
    const unset: Record<string, 1> = {};
    if (email && old.email === email) unset.email = 1;
    if (phone && old.phone === phone) unset.phone = 1;
    if (Object.keys(unset).length) {
      await User.updateOne({ _id: old._id }, { $unset: unset });
    }
  }

  return { email, phone };
};

/**
 * Same check for an edit payload: only runs when the payload changes the
 * email or phone, and writes the normalized values back into it.
 */
export const assertEditKeepsIdentityUnique = async (
  userId: Types.ObjectId | string,
  payload: Record<string, any>
) => {
  const hasEmail = payload.email !== undefined && payload.email !== null && payload.email !== "";
  const hasPhone = payload.phone !== undefined && payload.phone !== null && payload.phone !== "";
  if (!hasEmail && !hasPhone) return;

  const { email, phone } = await assertEmailPhoneAvailable({
    email: hasEmail ? payload.email : undefined,
    phone: hasPhone ? payload.phone : undefined,
    excludeUserId: userId,
  });
  if (email) payload.email = email;
  if (phone) payload.phone = phone;
};
