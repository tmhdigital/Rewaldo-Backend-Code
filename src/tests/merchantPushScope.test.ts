import express from "express";
import request from "supertest";

jest.mock("../config/redisClients", () => ({ pubClient: { isReady: false } }));
jest.mock("../shared/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

const sendMerchantPromotion = jest.fn();
jest.mock("../app/modules/pushNotification/push.service", () => ({
  PushService: {
    sendMerchantPromotion: (...args: unknown[]) => sendMerchantPromotion(...args),
  },
  trustedPushImage: () => undefined,
}));

import { merchantOwnerId } from "../shared/merchantOwner";
import {
  merchantPushKey,
  merchantPushRateLimit,
} from "../app/middlewares/rateLimiter";
import { PushController } from "../app/modules/pushNotification/push.controller";

const OWNER = "65a000000000000000000001";
const STAFF = "65a000000000000000000002";
const OTHER_OWNER = "65a000000000000000000003";

const owner = (id = OWNER) => ({ _id: id, role: "MERCHANT", isSubMerchant: false });
const staff = (merchantId: string | null = OWNER, id = STAFF) => ({
  _id: id,
  role: "ADMIN_MERCHANT",
  isSubMerchant: true,
  merchantId,
});

describe("merchantOwnerId", () => {
  it("main merchant -> own id", () => {
    expect(merchantOwnerId(owner())).toBe(OWNER);
  });

  it("staff (Admin) -> the owner's id, not their own", () => {
    expect(merchantOwnerId(staff())).toBe(OWNER);
  });

  it("ADMIN_MERCHANT without the isSubMerchant flag -> still the owner's id", () => {
    expect(
      merchantOwnerId({ _id: STAFF, role: "ADMIN_MERCHANT", merchantId: OWNER })
    ).toBe(OWNER);
  });

  it("staff without a merchantId -> null", () => {
    expect(merchantOwnerId(staff(null))).toBeNull();
  });

  it("no user -> null", () => {
    expect(merchantOwnerId(undefined)).toBeNull();
  });
});

describe("merchantPushKey", () => {
  it("owner and staff share one key", () => {
    const ownerKey = merchantPushKey({ user: owner() } as any);
    const staffKey = merchantPushKey({ user: staff() } as any);
    expect(ownerKey).toBe(`m:${OWNER}`);
    expect(staffKey).toBe(ownerKey);
  });

  it("another merchant has its own key", () => {
    expect(merchantPushKey({ user: owner(OTHER_OWNER) } as any)).toBe(
      `m:${OTHER_OWNER}`
    );
  });
});

// Real limiter (in-memory store, Redis mocked as not ready)
describe("merchantPushRateLimit: 5 per hour for owner + staff together", () => {
  const users: Record<string, any> = {};
  const makeApp = () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as any).user = users[String(req.headers["x-user"])];
      next();
    });
    app.post("/notify", ...merchantPushRateLimit, (req, res) => {
      // "fail" header: the send fails (e.g. 409 duplicate / no users matched)
      if (req.headers["x-fail"]) return res.status(409).json({ ok: false });
      return res.json({ ok: true });
    });
    return app;
  };
  const app = makeApp();
  const send = (user: string, fail = false) => {
    const r = request(app).post("/notify").set("x-user", user);
    return fail ? r.set("x-fail", "1") : r;
  };

  beforeAll(() => {
    users.owner = owner("65b000000000000000000001");
    users.staff = staff("65b000000000000000000001", "65b000000000000000000002");
    users.other = owner("65b000000000000000000003");
  });

  it("3 by owner + 2 by staff pass, the 6th (either one) is refused", async () => {
    for (let i = 0; i < 3; i++) expect((await send("owner")).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await send("staff")).status).toBe(200);

    const sixth = await send("staff");
    expect(sixth.status).toBe(429);
    expect(sixth.body.message).toMatch(/Too many notifications/);
    expect((await send("owner")).status).toBe(429);
  });

  it("another merchant is not affected", async () => {
    expect((await send("other")).status).toBe(200);
  });

  it("failed sends are not counted", async () => {
    users.fresh = owner("65b000000000000000000004");
    for (let i = 0; i < 10; i++) expect((await send("fresh", true)).status).toBe(409);
    for (let i = 0; i < 5; i++) expect((await send("fresh")).status).toBe(200);
    expect((await send("fresh")).status).toBe(429);
  });
});

describe("PushController.sendMerchantPromotion", () => {
  const run = async (user: any) => {
    const req: any = { user, body: { message: "Hello" }, files: undefined };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    await PushController.sendMerchantPromotion(req, res, next);
    return { res, next };
  };

  beforeEach(() => {
    sendMerchantPromotion.mockReset();
    sendMerchantPromotion.mockResolvedValue({ sentCount: 1 });
  });

  it("staff sends for the owner (owner id for customers, staff id as sender)", async () => {
    const { res } = await run(staff());
    expect(sendMerchantPromotion).toHaveBeenCalledWith(
      expect.any(Object),
      OWNER,
      STAFF
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("owner sends as before", async () => {
    await run(owner());
    expect(sendMerchantPromotion).toHaveBeenCalledWith(
      expect.any(Object),
      OWNER,
      OWNER
    );
  });

  it("staff account without a merchantId -> 403, nothing sent", async () => {
    const { next } = await run(staff(null));
    expect(sendMerchantPromotion).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403 })
    );
  });
});
