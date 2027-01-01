/**
 * Guests see what a NEW customer sees ("all_customer" + "new_customer"),
 * because after sign-up they are a new customer and can save exactly those
 * (G1). Logged-in customers keep seeing "all_customer" + their own segment.
 *
 * Models are replaced by a tiny in-memory store that applies the same Mongo
 * filter operators the services use ($in, $lte, $gte, equality), so both the
 * DB filter and the JS safety-net filter are exercised.
 */
const MERCHANT_ID = "65c000000000000000000001";
const USER_ID = "65c000000000000000000002";
const DAY = 24 * 60 * 60 * 1000;

const activePromo = (id: string, customerSegment: string, extra: Record<string, unknown> = {}) => ({
  _id: { toString: () => id },
  merchantId: { toString: () => MERCHANT_ID },
  name: `${customerSegment} promo`,
  customerSegment,
  status: "active",
  startDate: new Date(Date.now() - DAY),
  endDate: new Date(Date.now() + DAY),
  availableDays: ["all"],
  discountPercentage: 12.5,
  grossValue: 5000,
  ...extra,
});

const PROMOS = [
  activePromo("p-all", "all_customer"),
  activePromo("p-new", "new_customer"),
  activePromo("p-returning", "returning_customer"),
  activePromo("p-loyal", "loyal_customer"),
  activePromo("p-vip", "vip_customer"),
  // never shown to anyone
  activePromo("p-vip-expired", "vip_customer", { endDate: new Date(Date.now() - DAY) }),
  activePromo("p-loyal-off", "loyal_customer", { status: "inactive" }),
];
// What a guest (= new customer) can see and save after sign-up
const GUEST_VISIBLE = ["p-all", "p-new"];

const valueOf = (v: any) => (v && typeof v === "object" && "toString" in v && !(v instanceof Date) ? v.toString() : v);
const matchField = (docValue: any, cond: any): boolean => {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
    if ("$in" in cond) {
      const wanted = cond.$in.map(valueOf);
      const have = Array.isArray(docValue) ? docValue.map(valueOf) : [valueOf(docValue)];
      if (!have.some((h: any) => wanted.includes(h))) return false;
    }
    if ("$lte" in cond && !(docValue <= cond.$lte)) return false;
    if ("$gte" in cond && !(docValue >= cond.$gte)) return false;
    return true;
  }
  return valueOf(docValue) === valueOf(cond);
};
const matches = (filter: Record<string, any>, doc: any) =>
  Object.entries(filter).every(([k, cond]) => matchField(doc[k], cond));

const chain = (result: () => any) => {
  const c: any = {
    sort: () => c,
    limit: () => c,
    skip: () => c,
    select: () => c,
    collation: () => c,
    lean: async () => result(),
  };
  return c;
};

jest.mock("../app/modules/merchant/promotionMerchant/promotionMerchant.model", () => ({
  Promotion: {
    find: (filter: Record<string, any>) => chain(() => PROMOS.filter((p) => matches(filter, p))),
    countDocuments: async (filter: Record<string, any>) => PROMOS.filter((p) => matches(filter, p)).length,
    // Home list: first $match + $limit (the live-merchant $lookup is the
    // DB's job; every merchant here is live)
    aggregate: async (pipeline: any[]) => {
      const match = pipeline.find((st) => st.$match)?.$match ?? {};
      const limit = pipeline.find((st) => st.$limit)?.$limit ?? PROMOS.length;
      return PROMOS.filter((p) => matches(match, p)).slice(0, limit);
    },
    findById: (id: string) => chain(() => PROMOS.find((p) => p._id.toString() === id) ?? null),
  },
}));
jest.mock("../app/modules/user/user.model", () => ({
  User: {
    // category merchants + live merchant check
    find: () => chain(() => [{ _id: { toString: () => MERCHANT_ID }, website: null }]),
    exists: async () => true,
    findById: (id: string) =>
      chain(() =>
        id === USER_ID
          ? { status: "active" }
          : { _id: MERCHANT_ID, businessName: "Test Shop" }
      ),
  },
}));
jest.mock("../app/modules/customer/digitalCard/digitalCard.model", () => ({
  DigitalCard: { findOne: () => chain(() => null) },
  DigitalCardPromotion: {},
}));
jest.mock("../app/modules/customer/rating/rating.model", () => ({
  Rating: { aggregate: async () => [] },
}));
jest.mock("../shared/promotion/userSegment.util", () => ({
  getUserSegment: async () => "new_customer",
}));
jest.mock("../utils/cache.util", () => ({
  cacheGet: async () => null,
  cacheSet: async () => undefined,
}));
jest.mock("../app/modules/merchant/point&TierSystem/tier.model", () => ({ Tier: {} }));
jest.mock("../app/modules/adminSellandTier/adminPromotion/adminPromotion.model", () => ({ PromotionAdmin: {} }));
jest.mock("../app/modules/merchant/merchantCustomer/merchantCustomer.model", () => ({ MerchantCustomer: {} }));
jest.mock("../app/modules/merchant/merchantSellManagement/merchantSellManagement.model", () => ({ Sell: {} }));

import { GuestService } from "../app/modules/guest/guest.service";
import { PromotionService } from "../app/modules/merchant/promotionMerchant/promotionMerchant.service";

const ids = (list: any[]) => list.map((p) => p._id.toString()).sort();

describe("Guest: sees only what a new customer can save (G1)", () => {
  it("Home special promotions", async () => {
    const list = await GuestService.getPromotions({ limit: 50 });
    expect(ids(list)).toEqual(GUEST_VISIBLE);
  });

  it("Category screen (paged)", async () => {
    const res: any = await GuestService.getPromotionsByCategory({ categoryName: "Food" });
    expect(ids(res.data)).toEqual(GUEST_VISIBLE);
    expect(res.pagination).toEqual({ page: 1, limit: 20, total: 2, totalPage: 1 });
  });

  it("Category screen: limit is capped at 50", async () => {
    const res: any = await GuestService.getPromotionsByCategory({
      categoryName: "Food",
      limit: "5000",
    });
    expect(res.pagination.limit).toBe(50);
  });

  it("Category screen: category is required", async () => {
    await expect(GuestService.getPromotionsByCategory({})).rejects.toMatchObject({ statusCode: 400 });
  });

  it("Merchant page", async () => {
    const data: any = await GuestService.getMerchantDetails(MERCHANT_ID);
    expect(ids(data.promotions)).toEqual(GUEST_VISIBLE);
    expect(data.digitalCard).toBeNull();
  });

  it("Returning / loyal / VIP promotions do not open for a guest", async () => {
    for (const id of ["p-returning", "p-loyal", "p-vip"]) {
      await expect(GuestService.getPromotionById(id)).rejects.toMatchObject({ statusCode: 404 });
    }
    const promo: any = await GuestService.getPromotionById("p-new");
    expect(promo._id.toString()).toBe("p-new");
  });

  it("grossValue is never sent to a guest (G7)", async () => {
    const home = await GuestService.getPromotions({ limit: 50 });
    const cat: any = await GuestService.getPromotionsByCategory({ categoryName: "Food" });
    const details: any = await GuestService.getMerchantDetails(MERCHANT_ID);
    const one: any = await GuestService.getPromotionById("p-all");
    for (const p of [...home, ...cat.data, ...details.promotions, one]) {
      expect(p).not.toHaveProperty("grossValue");
      expect(p).toHaveProperty("discountPercentage");
    }
  });

  it("expired or inactive promotions stay hidden", async () => {
    await expect(GuestService.getPromotionById("p-vip-expired")).rejects.toMatchObject({ statusCode: 404 });
    await expect(GuestService.getPromotionById("p-loyal-off")).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("Logged-in customer: unchanged (all_customer + own segment)", () => {
  it("Category screen: new customer sees all + new only", async () => {
    const list = await PromotionService.getPromotionsByUserCategory("Food", USER_ID);
    expect(ids(list)).toEqual(["p-all", "p-new"]);
  });

  it("Merchant page: new customer sees all + new only", async () => {
    const data: any = await PromotionService.getDetailsOfMerchant(MERCHANT_ID, USER_ID);
    expect(ids(data.promotions)).toEqual(["p-all", "p-new"]);
  });

  it("no user and no guest option: all_customer only (as before)", async () => {
    const data: any = await PromotionService.getDetailsOfMerchant(MERCHANT_ID);
    expect(ids(data.promotions)).toEqual(["p-all"]);
  });
});
