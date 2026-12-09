import { Types } from 'mongoose';
import { User } from '../user/user.model';
import Referral from '../referral/referral.model';
import { generateCustomUserId } from '../user/user.utils';
import { USER_ROLES, USER_STATUS } from '../../../enums/user';

/**
 * Google/Apple sign-in found an UNVERIFIED account with this email: someone
 * typed the email at signup but never entered the OTP (it could be a
 * hijacker). Such an account was never used. Google/Apple has proven who
 * owns the email, so everything the earlier signup entered is removed and the
 * account becomes a fresh Google/Apple customer account. The owner then adds
 * their own phone (app step) and can set a password from the profile.
 *
 * Verified accounts are never changed here: the system cannot tell whether
 * their password belongs to a hijacker or to the real user.
 */
export const reclaimUnverifiedAccount = async (
  userId: Types.ObjectId | string,
  opts: {
    provider: 'google' | 'apple';
    providerId: string;
    firstName: string;
    lastName?: string;
    profile?: string;
  }
) => {
  const current = await User.findById(userId).select('role').lean();

  const set: Record<string, unknown> = {
    firstName: opts.firstName,
    [opts.provider === 'google' ? 'googleId' : 'appleId']: opts.providerId,
    authProviders: [opts.provider],
    verified: true,
    role: USER_ROLES.USER,
    status: USER_STATUS.ACTIVE,
  };
  if (opts.lastName) set.lastName = opts.lastName;
  if (opts.profile) set.profile = opts.profile;

  // A merchant-style id from a merchant signup becomes a customer id
  if (current?.role !== USER_ROLES.USER) {
    set.customUserId = await generateCustomUserId(USER_ROLES.USER);
  }

  // Everything the unverified signup entered
  const unset: Record<string, 1> = {
    password: 1,
    previousPasswords: 1,
    phone: 1,
    authentication: 1,
    sessionId: 1,
    fcmToken: 1,
    referredInfo: 1,
    approveStatus: 1,
    country: 1,
    city: 1,
  };
  if (!opts.lastName) unset.lastName = 1;
  if (!opts.profile) unset.profile = 1;

  await User.updateOne({ _id: userId }, { $set: set, $unset: unset });

  // The referral that signup applied (the referrer must not get credit)
  await Referral.deleteMany({ referredUser: userId });

  return User.findById(userId).select('+password');
};
