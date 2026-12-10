import { Types } from "mongoose";
import { User } from "../app/modules/user/user.model";
import { logger } from "../shared/logger";

/**
 * A device's push token belongs to whoever is logged in on it now. When a
 * device moves to another account, the token is removed from the previous
 * account, otherwise that account's pushes would keep arriving on this
 * device (for the new user to see).
 */
export const releaseFcmTokenFromOtherUsers = async (
  token: string | undefined | null,
  userId: string | Types.ObjectId
) => {
  if (!token) return;
  try {
    await User.updateMany(
      { _id: { $ne: userId }, fcmToken: token },
      { $unset: { fcmToken: 1 } }
    );
  } catch (err) {
    logger.error("Failed to release FCM token from other users", err);
  }
};
