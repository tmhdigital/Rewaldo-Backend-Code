import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiErrors';
import { User } from '../user/user.model';
import { sendOtp } from '../../../config/veevoTechOtp';
import { emailHelper } from '../../../helpers/emailHelper';
import { emailTemplate } from '../../../shared/emailTemplate';
import { jwtHelper } from '../../../helpers/jwtHelper';
import config from '../../../config';
import cryptoToken from '../../../utils/cryptoToken';
import { ResetToken } from '../resetToken/resetToken.model';
import * as crypto from 'crypto';
import { IPendingSignup } from '../user/pendingSignup.model';
import {
  completeSignupFromPending,
  consumePendingSignupOtp,
  findPendingSignup,
  resendPendingSignupOtp,
} from '../user/signup.service';
import { IUser } from '../user/user.interface';
import { consumeUserOtp, issueUserOtp } from './userOtp';
import { ACCOUNT_BLOCKED_MESSAGE, isAccountBlocked } from './accountGuard';

/* ----------------------------------------
   Who an OTP identifier belongs to
---------------------------------------- */

const isEmailIdentifier = (identifier: string) => identifier.includes('@');

const findUserByIdentifier = (identifier: string) => {
  const value = identifier.trim();
  return User.findOne(
    isEmailIdentifier(value) ? { email: value.toLowerCase() } : { phone: value }
  ).select('+authentication');
};

export type OtpTarget =
  | { kind: 'user'; user: any }
  | { kind: 'pending'; pending: IPendingSignup }
  | null;

/**
 * A live account (verified or deleted) wins; then a pending signup; then an
 * unverified account left over from the old signup flow.
 */
export const resolveOtpTarget = async (identifier: string): Promise<OtpTarget> => {
  const user = await findUserByIdentifier(identifier);
  if (user && (user.verified || user.isDeleted)) return { kind: 'user', user };

  const pending = await findPendingSignup(identifier);
  if (pending) return { kind: 'pending', pending };

  return user ? { kind: 'user', user } : null;
};

/**
 * Issues a password-reset style code for an existing user and sends it to
 * the identifier's channel. Shared by resend-otp and forgot-password.
 */
export const sendResetOtpToUser = async (
  user: any,
  isEmail: boolean,
  onCooldown: 'error' | 'silent'
) => {
  const via = isEmail ? 'email' : 'phone';
  const result = await issueUserOtp(user, isEmail ? 'emailOTP' : 'phoneOTP', onCooldown, {
    isResetPassword: true,
    resetVia: via,
  });

  if (result.sent) {
    if (isEmail) {
      const values = {
        name: user.firstName ?? '',
        lastName: user.lastName ?? '',
        otp: result.otp,
        email: user.email ?? '',
      };
      await emailHelper.sendEmail(emailTemplate.resetPassword(values));
    } else {
      await sendOtp(user.phone!, result.otp.toString());
    }
  }

  return { via, retryAfterSeconds: result.retryAfterSeconds };
};

/* ----------------------------------------
   RESEND OTP
---------------------------------------- */
export const resendOtpToDB = async (identifier: string) => {
  const isEmail = isEmailIdentifier(identifier);
  const target = await resolveOtpTarget(identifier);

  if (!target) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `User doesn't exist with this ${isEmail ? 'email' : 'phone'}`
    );
  }

  // Signup not verified yet: same code again to phone and email
  if (target.kind === 'pending') {
    const result = await resendPendingSignupOtp(target.pending, 'error');
    return {
      identifier,
      via: isEmail ? 'email' : 'phone',
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }

  const result = await sendResetOtpToUser(target.user, isEmail, 'error');
  return { identifier, ...result };
};

/* ----------------------------------------
   Login-like tokens after an OTP (same response as before)
---------------------------------------- */
const issueOtpTokens = async (user: any) => {
  const sessionId = crypto.randomUUID();
  const hashedSessionId = crypto.createHash('sha256').update(sessionId).digest('hex');

  await User.updateOne(
    { _id: user._id },
    { $set: { sessionId: hashedSessionId, 'authentication.isResetPassword': true } }
  );

  const accessToken = jwtHelper.createToken(
    {
      id: user._id,
      role: user.role,
      email: user.email,
      phoneNumber: user.phone,
      sessionId,
    },
    config.jwt.jwt_secret!,
    config.jwt.jwt_expire_in!
  );

  const resetToken = cryptoToken();
  await ResetToken.create({
    user: user._id,
    token: resetToken,
    expireAt: new Date(Date.now() + 5 * 60 * 1000),
  });

  return { accessToken, resetToken };
};

/* ----------------------------------------
   VERIFY OTP
---------------------------------------- */
export const verifyOtpToDB = async (payload: {
  identifier: string;
  oneTimeCode: number;
}): Promise<{
  message: string;
  accessToken: string;
  resetToken: string;
  // Set when this OTP finished a signup (the controller writes the audit log)
  signup?: { user: IUser; referralApplied: boolean; referredId?: string };
}> => {
  const { identifier, oneTimeCode } = payload;

  if (!identifier) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Email or phone is required');
  }
  if (!oneTimeCode) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Please provide OTP sent to your identifier');
  }

  const isEmail = isEmailIdentifier(identifier);
  const target = await resolveOtpTarget(identifier);

  if (!target) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist.");
  }

  // Signup: the user is created only now
  if (target.kind === 'pending') {
    await consumePendingSignupOtp(target.pending, oneTimeCode);
    const referredId = target.pending.referredId;
    const { user, referralApplied } = await completeSignupFromPending(target.pending);
    const tokens = await issueOtpTokens(user);
    return {
      message: 'OTP verified successfully',
      ...tokens,
      signup: { user, referralApplied, referredId },
    };
  }

  const user = target.user;

  // Deleted / suspended / blocked accounts get no token
  if (isAccountBlocked(user)) {
    throw new ApiError(StatusCodes.FORBIDDEN, ACCOUNT_BLOCKED_MESSAGE);
  }

  await consumeUserOtp(user, isEmail ? 'emailOTP' : 'phoneOTP', oneTimeCode);

  if (!user.verified) {
    await User.updateOne({ _id: user._id }, { $set: { verified: true } });
  }

  const tokens = await issueOtpTokens(user);
  return { message: 'OTP verified successfully', ...tokens };
};

/* ----------------------------------------
   VERIFY EMAIL
---------------------------------------- */
export const verifyEmailToDB = async (payload: { email: string; oneTimeCode: number }) => {
  const { email, oneTimeCode } = payload;

  if (!email || !email.includes('@')) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Valid email is required');
  }
  if (!oneTimeCode) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Please provide OTP sent to your email');
  }

  const target = await resolveOtpTarget(email);
  if (!target) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist.");
  }

  // Signup verified by email code: create the user (no tokens here)
  if (target.kind === 'pending') {
    await consumePendingSignupOtp(target.pending, oneTimeCode);
    const referredId = target.pending.referredId;
    const { user, referralApplied } = await completeSignupFromPending(target.pending);
    return {
      message: 'Email verified successfully',
      signup: { user, referralApplied, referredId },
    };
  }

  const user = target.user;
  if (user.verified) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Email already verified');
  }

  await consumeUserOtp(user, 'emailOTP', oneTimeCode);
  await User.updateOne({ _id: user._id }, { $set: { verified: true } });

  return { message: 'Email verified successfully' };
};
