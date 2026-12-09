



import { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import catchAsync from '../../../shared/catchAsync';
import sendResponse from '../../../shared/sendResponse';
import { AuthService } from './auth.service';
import ApiError from '../../../errors/ApiErrors';
import { jwtHelper } from '../../../helpers/jwtHelper';
import config from '../../../config';
import { Secret } from 'jsonwebtoken';
import { auditLog, auditReferral } from '../auditLog/audit.helper';
import { AUDIT_STATUS } from '../auditLog/audit.constants';
import {
  endSessionsForUser,
  endUserSession,
  startUserSession,
  touchUserSession,
} from '../auditLog/userSession.service';
import { User } from '../user/user.model';
import { ResetToken } from '../resetToken/resetToken.model';
import { SESSION_END_REASON } from '../auditLog/userSession.model';
import { USER_ROLES, USER_STATUS } from '../../../enums/user';

/* ----------------------------------------
   AUDIT: blocked / suspended account ka login try
   Login ka error pehle jaisa hi rehta hai; ye sirf background mein dekhta
   hai ke account blocked tha ya nahi, aur tha to log likhta hai.
---------------------------------------- */
const auditBlockedLogin = (req: Request, identifier: unknown) => {
  if (typeof identifier !== 'string' || !identifier.trim()) return;

  setImmediate(async () => {
    try {
      const user: any = await User.findOne({
        $or: [{ email: identifier }, { phone: identifier }],
      })
        .select('firstName lastName businessName email role status isDeleted')
        .lean();

      if (!user || user.isDeleted) return;
      if (![USER_STATUS.BLOCK, USER_STATUS.SUSPENDED].includes(user.status)) return;

      auditLog(req, {
        action: 'LOGIN_BLOCKED',
        status: AUDIT_STATUS.FAILED,
        actor: { userId: user._id, email: user.email, role: user.role },
        details: 'Blocked account attempted to log in',
        metadata: { accountStatus: user.status, loginMethod: 'password' },
      });
    } catch {
      // audit kabhi login ko affect nahi karta
    }
  });
};

/* ----------------------------------------
   COOKIE NAMES (CENTRALIZED)
---------------------------------------- */
const REFRESH_COOKIE = 'refreshToken';
const REFRESH_COOKIE_ADMIN = 'refreshToken_admin';
const REFRESH_COOKIE_BUSINESS = 'refreshToken_business';

/* ----------------------------------------
   COOKIE OPTIONS (PRODUCTION SAFE)
---------------------------------------- */
// const refreshCookieOptions = {
//   httpOnly: true,
//   secure: config.node_env === 'development',
//   sameSite: (config.node_env === 'development' ? 'lax' : 'none') as 'none' | 'lax',
//   path: '/',
//   maxAge: 30 * 24 * 60 * 60 * 1000,
// };


// auth.controller.ts
// Secure in production (HTTPS only); plain http works for local development
const isProduction = config.node_env === 'production';

const refreshCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax' as 'lax',
  path: '/',
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

/* ----------------------------------------
   COOKIE NAME RESOLVER
---------------------------------------- */
const getRefreshCookieName = (device?: string) => {
  if (!device) return REFRESH_COOKIE;

  const d = String(device).trim().toLowerCase();

  if (d === 'admin') return REFRESH_COOKIE_ADMIN;
  if (d === 'business' || d === 'merchant' || d === 'company')
    return REFRESH_COOKIE_BUSINESS;

  return `${REFRESH_COOKIE}_${d}`;
};

/* ----------------------------------------
   AUDIT: signup finished by an OTP (user created only now)
---------------------------------------- */
const auditSignupFromOtp = (
  req: Request,
  signup?: { user: any; referralApplied: boolean; referredId?: string }
) => {
  if (!signup?.user) return;
  const user = signup.user;
  const isMerchant = user.role === USER_ROLES.MERCHANT;

  auditLog(req, {
    action: isMerchant ? 'MERCHANT_SIGNUP' : 'CUSTOMER_SIGNUP',
    actor: { userId: String(user._id), role: user.role, email: user.email },
    target: { kind: 'User', id: String(user._id) },
    details: ({ actorName }) =>
      `New ${isMerchant ? 'merchant' : 'customer'} registered: ${actorName}`,
    metadata: {
      email: user.email,
      phone: user.phone,
      city: user.city,
      country: user.country,
      signupMethod: 'email',
    },
  });

  if (signup.referralApplied && signup.referredId) {
    auditReferral(req, user._id, signup.referredId);
  }
};

/* ----------------------------------------
   VERIFY EMAIL
---------------------------------------- */
const verifyEmail = catchAsync(async (req: Request, res: Response) => {
  const { signup, ...data } = await AuthService.verifyEmailToDB(req.body);

  auditSignupFromOtp(req, signup);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: data.message,
    data,
  });
});

/* ----------------------------------------
   VERIFY OTP
---------------------------------------- */
const verifyOtp = catchAsync(async (req: Request, res: Response) => {
  const data = await AuthService.verifyOtpToDB(req.body);

  auditSignupFromOtp(req, data.signup);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: data.message,
    data: {
      accessToken: data.accessToken,
      resetToken: data.resetToken,
    },
  });
});

/* ----------------------------------------
   LOGIN USER (FIXED COOKIE HANDLING)
---------------------------------------- */
const loginUser = catchAsync(async (req: Request, res: Response) => {
  let data: Awaited<ReturnType<typeof AuthService.loginUserFromDB>>;
  try {
    data = await AuthService.loginUserFromDB(req.body);
  } catch (error) {
    auditBlockedLogin(req, req.body?.identifier);
    throw error;
  }

  const cookieName = getRefreshCookieName(req.body.device);

  res.cookie(cookieName, data.refreshToken, refreshCookieOptions);

  const sessionHash = startUserSession(req, {
    userId: data.user.id,
    role: data.user.role,
    accessToken: data.accessToken,
    loginMethod: 'password',
  });
  auditLog(req, {
    action: 'LOGIN_SUCCESS',
    actor: { userId: data.user.id, role: data.user.role },
    sessionHash,
    details: ({ actorName }) => `${actorName} logged in`,
    metadata: { loginMethod: 'password', loginFrom: req.body?.device },
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User login successfully',
    data: {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
    },
  });
});

/* ----------------------------------------
   FORGOT PASSWORD
---------------------------------------- */
// Forgot password par request ke paas user nahi hota: identifier se dhundo
const auditForgotPassword = (req: Request, identifier: string) => {
  setImmediate(async () => {
    try {
      const query = String(identifier).includes('@') ? { email: identifier } : { phone: identifier };
      const user: any = await User.findOne(query).select('_id').lean();
      if (!user) return;
      auditLog(req, {
        action: 'FORGOT_PASSWORD',
        actor: { userId: user._id },
        details: 'Password reset requested',
      });
    } catch {
      // audit kabhi request ko affect nahi karta
    }
  });
};

const forgetPassword = catchAsync(async (req: Request, res: Response) => {
  const { identifier } = req.body;

  const data = await AuthService.forgetPasswordToDB(identifier);

  auditForgotPassword(req, identifier);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Please check your phone or email, we sent an OTP!',
    data,
  });
});

/* ----------------------------------------
   RESET PASSWORD
---------------------------------------- */
const resetPassword = catchAsync(async (req: Request, res: Response) => {
  const token = req.headers.authorization;

  // Audit ke liye: reset token kis user ka hai (reset ke baad token nahi rehta)
  const resetTokenDoc: any = token
    ? await ResetToken.findOne({ token }).select('user').lean().catch(() => null)
    : null;

  const { userId, ...data } = await AuthService.resetPasswordToDB(token!, req.body);

  // Password reset logs out every device (sessionId removed in the service)
  endSessionsForUser(userId, SESSION_END_REASON.PASSWORD_RESET);

  if (resetTokenDoc?.user) {
    auditLog(req, {
      action: 'PASSWORD_RESET',
      actor: { userId: resetTokenDoc.user },
      details: 'Password reset completed',
    });
  }

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Password reset successfully',
    data,
  });
});

/* ----------------------------------------
   CHANGE PASSWORD
---------------------------------------- */
const changePassword = catchAsync(async (req: Request, res: Response) => {
  const user = req.user;

  if (!user) throw new ApiError(StatusCodes.UNAUTHORIZED, 'User not authenticated');

  await AuthService.changePasswordToDB(user, req.body);

  auditLog(req, { action: 'PASSWORD_CHANGED', details: 'Password changed' });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Password changed successfully',
  });
});

/* ----------------------------------------
   NEW ACCESS TOKEN (FIXED COOKIE READ)
---------------------------------------- */
const newAccessToken = catchAsync(async (req: Request, res: Response) => {
  const device = req.body.device;


  if (!device) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Device type is required');
  }

  const refreshToken =
    req.cookies?.[getRefreshCookieName(device)] ||
    req.body.refreshToken;

  if (!refreshToken) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Refresh token not found');
  }

  const data = await AuthService.newAccessTokenToUser(refreshToken);

  touchUserSession(refreshToken);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Generate Access Token successfully',
    data,
  });
});

/* ----------------------------------------
   DELETE USER
---------------------------------------- */
const deleteUser = catchAsync(async (req: Request, res: Response) => {
  if (!req.user) throw new ApiError(StatusCodes.UNAUTHORIZED, 'User not authenticated');

  const data = await AuthService.deleteUserFromDB(req.user, req.body.password);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Account Deleted successfully',
    data,
  });
});

/* ----------------------------------------
   DELETE OWN USER
---------------------------------------- */
const deleteOwnUser = catchAsync(async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  if (!userId) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'User ID missing in request token');
  }

  // password for password accounts, oneTimeCode for Google-only accounts
  const { password, oneTimeCode } = req.body;

  const data = await AuthService.deleteOwnUserAccount(userId, {
    password,
    oneTimeCode: oneTimeCode !== undefined ? Number(oneTimeCode) : undefined,
  });

  auditLog(req, {
    action: 'ACCOUNT_DELETED',
    target: { kind: 'User', id: userId },
    details: ({ actorName }) => `${actorName} deleted their account`,
  });
  endSessionsForUser(userId);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User account deleted successfully',
    data,
  });
});

/* ----------------------------------------
   RESEND OTP
---------------------------------------- */
const resendOtp = catchAsync(async (req: Request, res: Response) => {
  const { identifier } = req.body;

  if (!identifier) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Email or phone is required');
  }

  const data = await AuthService.resendOtpToDB(identifier);

  res.status(StatusCodes.OK).json({
    success: true,
    message: `OTP resent successfully via ${data.via}`,
    data,
  });
});


/* ----------------------------------------
   LOGOUT USER
---------------------------------------- */

const logoutUser = catchAsync(async (req: Request, res: Response) => {
  const device = req.body.device;

  const cookieName = getRefreshCookieName(device);

  res.clearCookie(cookieName, {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    path: '/',
  });


  const userId = (req.user as any)?._id;
  if (!userId) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, 'User not authenticated');
  }

  await AuthService.logoutUserFromDB(userId);

  endUserSession(req);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Logout successful",
  });
});
/* ----------------------------------------
   UPLOAD DOCUMENT IMAGES
---------------------------------------- */
const uploadDocumentImages = async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  if (!userId) throw new ApiError(400, 'User ID is required');

  const files = req.files as { [fieldname: string]: Express.Multer.File[] };

  if (!files?.image) {
    throw new ApiError(400, 'No images uploaded');
  }

  const data = await AuthService.uploadDocumentImagesToDB(userId, files.image);

  res.status(200).json({
    success: true,
    message: 'Images uploaded successfully',
    data,
  });
};

/* ----------------------------------------
   ARCHIVE USER
---------------------------------------- */
const archiveUser = catchAsync(async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;

  if (!authHeader?.startsWith('Bearer ')) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Authorization token is required');
  }

  const token = authHeader.split(' ')[1];

  const decoded = jwtHelper.verifyToken(token, config.jwt.jwt_secret as Secret);

  const userId = (decoded as any)?.id;

  if (!userId) {
    throw new ApiError(StatusCodes.UNAUTHORIZED, 'Invalid token');
  }

  const data = await AuthService.archiveUserInDB(userId);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User archived successfully',
    data,
  });
});

/* ----------------------------------------
   AUDIT: Google / Apple login (pehli dafa ho to signup bhi)
---------------------------------------- */
const auditSocialLogin = (
  req: Request,
  data: { accessToken: string; user: { id: any; role: string }; isFirstLogin?: boolean },
  method: 'google' | 'apple'
) => {
  const actor = { userId: data.user.id, role: data.user.role };
  const sessionHash = startUserSession(req, {
    userId: data.user.id,
    role: data.user.role,
    accessToken: data.accessToken,
    loginMethod: method,
  });
  const label = method === 'google' ? 'Google' : 'Apple';

  if (data.isFirstLogin) {
    auditLog(req, {
      action: 'CUSTOMER_SIGNUP',
      actor,
      sessionHash,
      target: { kind: 'User', id: data.user.id },
      details: ({ actorName }) => `New customer registered: ${actorName}`,
      metadata: { signupMethod: method },
    });
  }

  auditLog(req, {
    action: method === 'google' ? 'GOOGLE_LOGIN' : 'APPLE_LOGIN',
    actor,
    sessionHash,
    details: ({ actorName }) => `${actorName} logged in with ${label}`,
    metadata: { loginMethod: method },
  });
};

/* ----------------------------------------
   GOOGLE LOGIN
---------------------------------------- */
const googleLogin = catchAsync(async (req: Request, res: Response) => {
  const { idToken, fcmToken } = req.body;

  const data = await AuthService.googleLoginToDB(idToken, fcmToken);

  auditSocialLogin(req, data, 'google');

  // Customer app only, so same refresh cookie as password login with device "user"
  res.cookie(getRefreshCookieName('user'), data.refreshToken, refreshCookieOptions);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User login successfully',
    data,
  });
});

/* ----------------------------------------
   APPLE LOGIN
---------------------------------------- */
const appleLogin = catchAsync(async (req: Request, res: Response) => {
  const { identityToken, rawNonce, authorizationCode, firstName, lastName, fcmToken } = req.body;

  const data = await AuthService.appleLoginToDB({
    identityToken,
    rawNonce,
    authorizationCode,
    firstName,
    lastName,
    fcmToken,
  });

  auditSocialLogin(req, data, 'apple');

  // Customer app only, so same refresh cookie as password login with device "user"
  res.cookie(getRefreshCookieName('user'), data.refreshToken, refreshCookieOptions);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'User login successfully',
    data,
  });
});

/* ----------------------------------------
   GOOGLE SIGN-UP: PHONE + REFERRAL STEPS
---------------------------------------- */
const sendPhoneOtp = catchAsync(async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  const data = await AuthService.sendPhoneOtpToDB(userId, req.body.phone);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'We sent a code to your phone',
    data,
  });
});

const verifyPhoneOtp = catchAsync(async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  const data = await AuthService.verifyPhoneOtpToDB(userId, req.body.oneTimeCode);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Phone number verified',
    data,
  });
});

const applyReferral = catchAsync(async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  await AuthService.applyReferralToDB(userId, req.body.referralId);

  auditReferral(req, userId, req.body.referralId);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'Referral applied successfully',
  });
});

/* ----------------------------------------
   DELETE ACCOUNT OTP (accounts without password)
---------------------------------------- */
const sendDeleteAccountOtp = catchAsync(async (req: Request, res: Response) => {
  const userId = (req.user as any)?._id;

  const data = await AuthService.sendDeleteAccountOtpToDB(userId);

  auditLog(req, { action: 'DELETE_ACCOUNT_OTP', details: 'OTP requested for account deletion' });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: 'We sent a code to your phone',
    data,
  });
});

/* ----------------------------------------
   EXPORT
---------------------------------------- */
export const AuthController = {
  verifyEmail,
  loginUser,
  forgetPassword,
  resetPassword,
  changePassword,
  newAccessToken,
  deleteUser,
  deleteOwnUser,
  resendOtp,
  verifyOtp,
  uploadDocumentImages,
  archiveUser,
  googleLogin,
  appleLogin,
  logoutUser,
  sendPhoneOtp,
  verifyPhoneOtp,
  applyReferral,
  sendDeleteAccountOtp,
};