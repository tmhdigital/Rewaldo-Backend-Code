jest.mock("../config/firebase", () => ({
  __esModule: true,
  default: { messaging: jest.fn() },
}));
jest.mock("../app/modules/user/user.model", () => ({ User: { find: jest.fn() } }));
jest.mock("../helpers/removeInvalidFcmTokens", () => ({ removeInvalidFcmTokens: jest.fn() }));
jest.mock("../shared/logger", () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import { Types } from "mongoose";
import admin from "../config/firebase";
import { User } from "../app/modules/user/user.model";
import { pushToUsers } from "../helpers/pushHelper";
import { NotificationScreen, notificationLink } from "../shared/notificationLink";
import { DISCLAIMER_NOTIFICATION_MAP } from "../app/modules/disclaimer/disclaimer.notification.config";
import { DisclaimerTypes } from "../app/modules/disclaimer/disclaimer.constants";

describe("notificationLink", () => {
  it("merchant link carries the merchant id as a string", () => {
    const id = new Types.ObjectId();
    expect(notificationLink.merchant(id)).toEqual({
      screen: "merchant",
      merchantId: id.toString(),
    });
  });

  it("points & tiers, promotion and points history links carry their ids as strings", () => {
    const merchantId = new Types.ObjectId();
    const promotionId = new Types.ObjectId();
    const digitalCardId = new Types.ObjectId();
    expect(notificationLink.pointsTier(merchantId)).toEqual({
      screen: "points_tier",
      merchantId: merchantId.toString(),
    });
    expect(notificationLink.promotion(merchantId, promotionId)).toEqual({
      screen: "promotion",
      merchantId: merchantId.toString(),
      promotionId: promotionId.toString(),
    });
    expect(
      notificationLink.pointsHistory({ merchantId, digitalCardId, cardCode: "DG-1" })
    ).toEqual({
      screen: "points_history",
      merchantId: merchantId.toString(),
      digitalCardId: digitalCardId.toString(),
      cardCode: "DG-1",
      merchantName: "",
      image: "",
    });
  });

  it("other links carry only the screen", () => {
    expect(notificationLink.membership()).toEqual({ screen: "membership" });
    expect(notificationLink.referral()).toEqual({ screen: "referral" });
    expect(notificationLink.terms()).toEqual({ screen: "terms" });
    expect(notificationLink.privacy()).toEqual({ screen: "privacy" });
  });

  it("each disclaimer notification opens the matching policy screen", () => {
    const m = DISCLAIMER_NOTIFICATION_MAP;
    expect(m[DisclaimerTypes.CUSTOMER_TERMS_AND_CONDITIONS].screen).toBe(NotificationScreen.TERMS);
    expect(m[DisclaimerTypes.MERCHANT_TERMS_AND_CONDITIONS].screen).toBe(NotificationScreen.TERMS);
    expect(m[DisclaimerTypes.CUSTOMER_PRIVACY_POLICY].screen).toBe(NotificationScreen.PRIVACY);
    expect(m[DisclaimerTypes.MERCHANT_PRIVACY_POLICY].screen).toBe(NotificationScreen.PRIVACY);
  });

  it("the link reaches the app in the push data, next to type", async () => {
    const send = jest.fn(async (m) => ({
      successCount: m.tokens.length,
      failureCount: 0,
      responses: m.tokens.map(() => ({ success: true })),
    }));
    (admin.messaging as jest.Mock).mockReturnValue({ sendEachForMulticast: send });
    (User.find as jest.Mock).mockImplementation(() => ({
      select: () => ({ lean: async () => [{ fcmToken: "t1" }] }),
    }));
    const merchantId = new Types.ObjectId();

    await pushToUsers([new Types.ObjectId().toString()], {
      title: "t",
      body: "b",
      data: { notificationId: "n1", ...notificationLink.merchant(merchantId) },
    });

    expect(send.mock.calls[0][0].data).toMatchObject({
      notificationId: "n1",
      screen: "merchant",
      merchantId: merchantId.toString(),
    });
  });
});
