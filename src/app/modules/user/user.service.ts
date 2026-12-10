import { CreateUserPayload, IUser } from "./user.interface";
import { JwtPayload } from "jsonwebtoken";
import { User } from "./user.model";
import { StatusCodes } from "http-status-codes";
import ApiError from "../../../errors/ApiErrors";

import unlinkFile from "../../../shared/unlinkFile";


import { Subscription } from "../subscription/subscription.model";
// import { IPackage } from "../corePackage/corePackage.interface";
import { DigitalCard, DigitalCardPromotion } from "../customer/digitalCard/digitalCard.model";

// import { sendOtp } from "../../../config/m3sms";
import { startSignupToDB } from "./signup.service";
import { releaseFcmTokenFromOtherUsers } from "../../../helpers/fcmTokenHelper";




// interface IPackageWithId extends IPackage {
//   _id: string;
//   isFreeTrial?: boolean;
// }

// Signup no longer writes to `users`: details wait in PendingSignup until the
// OTP is verified (see signup.service.ts and verifyOtpToDB).
const createUserToDB = (payload: CreateUserPayload) => startSignupToDB(payload);





const getUserProfileFromDB = async (
  user: JwtPayload
): Promise<
  Partial<IUser> & {
    subscriptions: any[];
    totalSubscriptions: number;
    hasUsedFreePlan: boolean;
  }
> => {
  const { _id } = user;

  const isExistUser: any = await User.findById(_id).lean();
  if (!isExistUser) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");
  }

  const subscriptions: any[] = await Subscription.find({ user: _id })
    .populate({ path: "package", select: "title price duration isFreeTrial" })
    .lean();

  const formattedSubscriptions = subscriptions.map((sub) => ({
    subscriptionId: sub._id,
    packageId: sub.package?._id || null,
    packageTitle: sub.package?.title || "Deleted Package",
    price: sub.price,
    duration: sub.package?.duration || "N/A",
    startDate: sub.currentPeriodStart,
    endDate: sub.currentPeriodEnd,
    status: sub.status,
    trxId: sub.trxId,
    subscriptionStripeId: sub.subscriptionId,
  }));

  // 🔥 Check free plan usage
  const hasUsedFreePlan = subscriptions.some(
    (sub) => sub.package?.isFreeTrial === true
  );

  // Accounts created with Google have no password until they set one
  const hasPassword = Boolean(
    await User.exists({ _id, password: { $exists: true, $nin: [null, ""] } })
  );

  return {
    ...isExistUser,
    subscriptions: formattedSubscriptions,
    totalSubscriptions: subscriptions.length,
    hasUsedFreePlan, // ✅ NEW FIELD
    hasPassword,
  };
};


const updateProfileToDB = async (
  user: JwtPayload,
  payload: Partial<IUser>
): Promise<Partial<IUser | null>> => {
  const { _id } = user;

  const isExistUser = await User.isExistUserById(_id);
  if (!isExistUser) {
    throw new ApiError(StatusCodes.BAD_REQUEST, "User doesn't exist!");
  }

  // unlink old files
  if (payload.profile && isExistUser.profile) {
    unlinkFile(isExistUser.profile);
  }

  if (payload.photo && isExistUser.photo) {
    unlinkFile(isExistUser.photo);
  }

  if (payload.fcmToken) {
    await releaseFcmTokenFromOtherUsers(payload.fcmToken, _id);
  }

  try {
    const updateDoc = await User.findOneAndUpdate(
      { _id },
      payload,
      {
        new: true,
        runValidators: true,
      }
    );

    return updateDoc;
  } catch (error: any) {
    /* -----------------------------
       🔴 Handle Duplicate Key Error
    ------------------------------*/
    if (error?.code === 11000) {
      const field = Object.keys(error.keyValue || {})[0];

      throw new ApiError(
        StatusCodes.CONFLICT,
        `This ${field} already exists`
      );
    }

    throw error;
  }
};


const getUserOnlineStatusFromDB = async (userId: string) => {
  const user = await User.findById(userId);
  if (!user) throw new Error("User not found");

  const now = new Date();
  const diffMinutes = (now.getTime() - user.lastActive.getTime()) / 1000 / 60;

  const isOnline = diffMinutes <= 5; // 5 মিনিটের মধ্যে active হলে online

  return {
    userId: user._id.toString(),
    name: user.firstName + " " + user.lastName,
    isOnline,
    lastActive: user.lastActive,
    lastActiveMinutesAgo: Math.floor(diffMinutes),
  };
};



const getUserSummaryCountsFromDB = async (userId: string) => {
  // 1️⃣ Fetch subscriptions with package title
  // Oldest → newest purchase. The customer app shows the LAST title as the
  // current plan in the home top bar. Without an explicit sort MongoDB used
  // the { user, status } index and returned "active" rows before "expired"
  // ones, so an expired Free Trial ended up last and was shown instead of
  // the plan the user just bought.
  const subscriptions = await Subscription.find({ user: userId })
    .sort({ currentPeriodStart: 1, createdAt: 1 })
    .populate("package", "title")
    .lean();

  const subscriptionTitles = subscriptions
    .map((sub) => (sub.package as any)?.title)
    .filter(Boolean);

  // 2️⃣ Total spent
  const totalSpent = subscriptions.reduce(
    (sum, sub) => sum + (sub.price || 0),
    0
  );

  // 3️⃣ Fetch digital cards once (reuse)
  const digitalCards = await DigitalCard.find({ userId }).lean();

  // 4️⃣ Total digital cards
  const totalDigitalCards = digitalCards.length;

  // 5️⃣ Total promotions via DigitalCardPromotion collection (exclude expired)
  const digitalCardIds = digitalCards.map((c) => c._id);
  const totalPromotions = await DigitalCardPromotion.countDocuments({
    digitalCardId: { $in: digitalCardIds },
    status: { $ne: "expired" },
  });

  return {
    totalSpent,
    totalDigitalCards,
    totalPromotions,
    subscriptionTitles,
  };
};

export const UserService = {
  createUserToDB,
  getUserProfileFromDB,
  updateProfileToDB,
  getUserOnlineStatusFromDB,
  getUserSummaryCountsFromDB,
};