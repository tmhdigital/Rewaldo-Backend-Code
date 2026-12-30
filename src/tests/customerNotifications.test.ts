jest.mock("../helpers/notificationsHelper", () => ({ sendNotification: jest.fn() }));
jest.mock("../shared/logger", () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock("../app/modules/user/user.model", () => ({
  User: { find: jest.fn(), findById: jest.fn() },
}));
jest.mock("../app/modules/customer/digitalCard/digitalCard.model", () => ({
  DigitalCard: { distinct: jest.fn(), findById: jest.fn() },
}));
jest.mock("../app/modules/merchant/merchantCustomer/merchantCustomer.model", () => ({
  MerchantCustomer: { find: jest.fn() },
}));
jest.mock("../app/modules/merchant/point&TierSystem/tier.model", () => ({
  Tier: { find: jest.fn() },
}));
jest.mock("../app/modules/merchant/merchantSellManagement/merchantSellManagement.model", () => ({
  Sell: { aggregate: jest.fn() },
}));
jest.mock("../app/modules/kuickpay/kuickpayOrder.model", () => ({
  KuickpayOrder: { updateOne: jest.fn() },
}));

import { Types } from "mongoose";
import { sendNotification } from "../helpers/notificationsHelper";
import { logger } from "../shared/logger";
import { User } from "../app/modules/user/user.model";
import { DigitalCard } from "../app/modules/customer/digitalCard/digitalCard.model";
import { MerchantCustomer } from "../app/modules/merchant/merchantCustomer/merchantCustomer.model";
import { Tier } from "../app/modules/merchant/point&TierSystem/tier.model";
import { Sell } from "../app/modules/merchant/merchantSellManagement/merchantSellManagement.model";
import { KuickpayOrder } from "../app/modules/kuickpay/kuickpayOrder.model";
import {
  isPromotionRunning,
  notifyCardHoldersOfPromotion,
} from "../app/modules/merchant/promotionMerchant/promotionNotification";
import { notifyPurchaseCompleted } from "../app/modules/merchant/merchantSellManagement/purchaseNotification";
import { notifyTierDowngrades } from "../app/modules/merchant/point&TierSystem/tierNotification";
import { notifyMembershipPaid } from "../app/modules/kuickpay/paymentNotification";

const send = sendNotification as jest.Mock;
const id = () => new Types.ObjectId();
/** A mongoose-like query: chainable, resolves at lean(). */
const query = (value: unknown) => {
  const q: any = { select: () => q, sort: () => q, lean: async () => value };
  return q;
};
const DAY = 24 * 60 * 60 * 1000;

const merchantId = id();
const [vip, fresh, noRow] = [id(), id(), id()];

const mockHolders = () => {
  (DigitalCard.distinct as jest.Mock).mockResolvedValue([vip, fresh, noRow]);
  (User.find as jest.Mock).mockReturnValue(
    query([vip, fresh, noRow].map((_id) => ({ _id })))
  );
  (User.findById as jest.Mock).mockReturnValue(query({ businessName: "Cafe" }));
  (MerchantCustomer.find as jest.Mock).mockReturnValue(
    query([
      { customerId: vip, segment: "vip_customer" },
      { customerId: fresh, segment: "new_customer" },
    ])
  );
};

const promo = (over = {}) => ({
  _id: id(),
  merchantId,
  name: "Deal",
  discountPercentage: 20,
  customerSegment: "all_customer",
  startDate: new Date(Date.now() - DAY),
  endDate: new Date(Date.now() + 5 * DAY),
  status: "active",
  image: "https://x/y.png",
  ...over,
});

describe("isPromotionRunning", () => {
  const p = {
    startDate: "2026-12-30T00:00:00.000Z",
    endDate: "2026-12-31T23:59:59.999Z",
  };
  it("counts days in Pakistan time", () => {
    // 30 Dec 01:00 in Pakistan = 29 Dec 20:00 UTC
    expect(isPromotionRunning(p, new Date("2026-12-29T20:00:00Z"))).toBe(true);
    expect(isPromotionRunning(p, new Date("2026-12-29T18:00:00Z"))).toBe(false);
    expect(isPromotionRunning(p, new Date("2026-12-31T18:00:00Z"))).toBe(true);
    expect(isPromotionRunning(p, new Date("2026-12-31T20:00:00Z"))).toBe(false);
  });
});

describe("new promotion", () => {
  beforeEach(mockHolders);

  it("all customers: every card holder, linked to the promotion", async () => {
    const p = promo();
    await notifyCardHoldersOfPromotion(p);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      userIds: [vip, fresh, noRow].map(String),
      metadata: { screen: "promotion", promotionId: String(p._id) },
      attachments: ["https://x/y.png"],
    });
  });

  it("one segment: only its customers; no segment row counts as new", async () => {
    await notifyCardHoldersOfPromotion(promo({ customerSegment: "vip_customer" }));
    await notifyCardHoldersOfPromotion(promo({ customerSegment: "new_customer" }));
    expect(send.mock.calls[0][0].userIds).toEqual([String(vip)]);
    expect(send.mock.calls[1][0].userIds).toEqual([fresh, noRow].map(String));
  });

  it("a future, ended or inactive promotion sends nothing", async () => {
    await notifyCardHoldersOfPromotion(promo({ startDate: new Date(Date.now() + 2 * DAY) }));
    await notifyCardHoldersOfPromotion(promo({ endDate: new Date(Date.now() - 2 * DAY), startDate: new Date(0) }));
    await notifyCardHoldersOfPromotion(promo({ status: "inactive" }));
    expect(send).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    (DigitalCard.distinct as jest.Mock).mockRejectedValue(new Error("db"));
    await expect(notifyCardHoldersOfPromotion(promo())).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe("purchase completed", () => {
  const sell = (over = {}) => ({
    _id: id(),
    merchantId,
    userId: vip,
    digitalCardId: id(),
    totalBill: 1000,
    pointsEarned: 12.3456,
    pointRedeemed: 0,
    ...over,
  });
  beforeEach(() => {
    (User.findById as jest.Mock).mockReturnValue(query({ businessName: "Cafe" }));
    (DigitalCard.findById as jest.Mock).mockReturnValue(query({ cardCode: "DG-1" }));
    (Sell.aggregate as jest.Mock).mockResolvedValue([{ total: 500 }]);
    (Tier.find as jest.Mock).mockReturnValue(
      query([
        { name: "Basic", pointsThreshold: 0, minTotalSpend: 0 },
        { name: "Gold", pointsThreshold: 100, minTotalSpend: 1200 },
      ])
    );
  });

  it("same tier: only the points notification", async () => {
    await notifyPurchaseCompleted(sell(), { before: 10, after: 22 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({
      title: "You earned 12.35 points",
      metadata: { screen: "points_history", cardCode: "DG-1", merchantName: "Cafe" },
    });
  });

  it("higher tier: a second notification, linked to Points & Tiers", async () => {
    await notifyPurchaseCompleted(sell(), { before: 95, after: 107 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].body).toContain('"Gold"');
    expect(send.mock.calls[1][0].metadata.screen).toBe("points_tier");
  });

  it("reaching the points but not the minimum spend is not an upgrade", async () => {
    await notifyPurchaseCompleted(sell({ totalBill: 100 }), { before: 95, after: 107 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("tier downgrades", () => {
  it("customers with the same change share one notification", async () => {
    (User.find as jest.Mock).mockReturnValue(query([{ _id: merchantId, businessName: "Cafe" }]));
    const drop = { merchantId: String(merchantId), fromTier: "Gold", toTier: "Basic" };
    await notifyTierDowngrades([
      { ...drop, userId: "a" },
      { ...drop, userId: "b" },
      { ...drop, userId: "c", fromTier: "Platinum", toTier: "Gold" },
    ]);
    expect(send.mock.calls.map((c) => c[0].userIds)).toEqual([["a", "b"], ["c"]]);
  });
});

describe("membership paid", () => {
  it("is sent once when Kuickpay confirms the same order twice", async () => {
    (KuickpayOrder.updateOne as jest.Mock)
      .mockResolvedValueOnce({ modifiedCount: 1 })
      .mockResolvedValueOnce({ modifiedCount: 0 });
    const input = {
      orderId: "1",
      userId: vip,
      packageTitle: "Gold",
      activeUntil: new Date("2027-01-30T20:00:00Z"),
    };
    await notifyMembershipPaid(input);
    await notifyMembershipPaid(input);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].body).toBe('Your "Gold" membership is active until 31 Jan 2027.');
  });
});
