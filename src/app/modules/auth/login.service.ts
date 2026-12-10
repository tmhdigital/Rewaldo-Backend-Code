import crypto from "crypto";
import bcrypt from "bcrypt";
import { Secret } from "jsonwebtoken";
import { StatusCodes } from "http-status-codes";

import config from "../../../config";
import ApiError from "../../../errors/ApiErrors";
import { jwtHelper } from "../../../helpers/jwtHelper";
import { User } from "../user/user.model"; // adjust import path as needed
import { ILoginData } from "../../../types/auth";
import { USER_STATUS } from "../../../enums/user";
import { releaseFcmTokenFromOtherUsers } from "../../../helpers/fcmTokenHelper";

const INVALID_CREDENTIALS = "Invalid email/phone or password.";

// bcrypt hash of a random string: compared against when the account has no
// password, so every failed login takes about the same time.
let dummyHashPromise: Promise<string> | null = null;
const dummyPasswordHash = () =>
  (dummyHashPromise ??= bcrypt.hash(
    crypto.randomBytes(16).toString("hex"),
    Number(config.bcrypt_salt_rounds) || 12
  ));

export const loginUserFromDB = async (
  payload: ILoginData & {
    device: string;
    fcmToken?: string;
  }
) => {

  const { identifier, password, device, fcmToken } = payload;

  const DEVICE_ROLE_MAP: Record<string, string[]> = {
    merchant: ["MERCHANT", "VIEW_MERCHANT", "ADMIN_MERCHANT"],
    admin: ["ADMIN", "SUPER_ADMIN", "ADMIN_REP", "ADMIN_SELL", "VIEW_ADMIN"],
    user: ["USER"],
  };
  const allowedRoles = DEVICE_ROLE_MAP[device?.toLowerCase()];
  if (!allowedRoles) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Invalid device type.");
  }

  const user: any = await User.findOne({
    $or: [{ email: identifier }, { phone: identifier }],
  }).select("+password");

  // Same message (and a bcrypt compare either way) whether the account is
  // missing, has no password (Google/Apple only) or the password is wrong,
  // so the response does not reveal which accounts exist.
  const passwordOk = await User.isMatchPassword(
    String(password ?? ""),
    user?.password || (await dummyPasswordHash())
  );
  if (!user || !user.password || !password || !passwordOk) {
    throw new ApiError(StatusCodes.BAD_REQUEST, INVALID_CREDENTIALS);
  }

  // Only someone who knows the password sees the account's state
  if (user.isDeleted || user.status === USER_STATUS.SUSPENDED) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "Your account has been suspended or deleted. Please contact support."
    );
  }

  if (!user.verified) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "Please verify your account before logging in."
    );
  }

  if (user.status !== USER_STATUS.ACTIVE) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "Your account is not active yet.");
  }

  if (!allowedRoles.includes(user.role)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "This account cannot sign in from this app."
    );
  }

  return createLoginSession(user, fcmToken);
};

/**
 * Starts a new single-device session: new sessionId (checked by the auth
 * middleware), access + refresh tokens, and the user summary the apps use
 * to decide the next screen. Shared by password and Google login.
 */
export const createLoginSession = async (user: any, fcmToken?: string) => {
  const sessionId = crypto.randomUUID();

  const hashedSessionId = crypto.createHash("sha256").update(sessionId).digest("hex");

  // tokens
  const accessToken = jwtHelper.createToken(
    {
      id: user._id,
      role: user.role,
      email: user.email,
      sessionId,
    },
    config.jwt.jwt_secret as Secret,
    config.jwt.jwt_expire_in as string
  );

  const refreshToken = jwtHelper.createToken(
    {
      id: user._id,
      role: user.role,
      email: user.email,
      sessionId,
    },
    config.jwt.jwtRefreshSecret as Secret,
    config.jwt.jwtRefreshExpiresIn as string
  );

  await releaseFcmTokenFromOtherUsers(fcmToken, user._id);
  await User.findByIdAndUpdate(user._id, {
    sessionId: hashedSessionId,
    ...(fcmToken && { fcmToken }),
  });

  return {
    accessToken,
    refreshToken,
    user: {
      id: user._id,
      role: user.role,
      pages: user.pages || [],
      subscription: user.subscription,
      businessName: user.businessName || "",
      isUserWaiting: user.isUserWaiting,
      location: user.location ?? {
        type: "Point",
        coordinates: [0, 0],
      },
    },
  };
};

export const logoutUserFromDB = async (userId: string) => {
  const user = await User.findById(userId);

  if (!user) {
    throw new ApiError(
      StatusCodes.NOT_FOUND,
      "User not found"
    );
  }

  await User.findByIdAndUpdate(userId, {
    $unset: {
      sessionId: 1,
      fcmToken: 1,
    },
  });

  return null;
};
