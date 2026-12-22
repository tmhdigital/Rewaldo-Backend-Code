import {
  adminPushSchema,
  merchantPushSchema,
  parsePushInput,
  PUSH_BODY_MAX,
  PUSH_TITLE_MAX,
} from "../app/modules/pushNotification/push.validation";

const expect400 = (fn: () => unknown, text: RegExp) => {
  try {
    fn();
  } catch (err: any) {
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(text);
    return;
  }
  throw new Error("expected a 400 error");
};

describe("adminPushSchema", () => {
  it("accepts what the admin dashboard sends", () => {
    const out = parsePushInput(adminPushSchema, {
      sendType: "USER",
      title: " Eid offer ",
      body: "Hello",
      country: "Pakistan",
      city: "Lahore",
      status: "active",
    });
    expect(out).toEqual({
      sendType: "USER",
      title: "Eid offer",
      body: "Hello",
      country: "Pakistan",
      city: "Lahore",
      status: "active",
    });
  });

  it("defaults sendType to ALL and accepts lower case", () => {
    expect(parsePushInput(adminPushSchema, { title: "a", body: "b" }).sendType).toBe("ALL");
    expect(parsePushInput(adminPushSchema, { sendType: "merchant", title: "a", body: "b" }).sendType).toBe("MERCHANT");
  });

  it("rejects a missing or empty title / body with 400", () => {
    expect400(() => parsePushInput(adminPushSchema, { body: "b" }), /title: Title is required/);
    expect400(() => parsePushInput(adminPushSchema, { title: "  ", body: "b" }), /title/);
    expect400(() => parsePushInput(adminPushSchema, { title: "a" }), /body: Body is required/);
  });

  it("rejects text over the FCM-safe limits", () => {
    expect400(
      () => parsePushInput(adminPushSchema, { title: "x".repeat(PUSH_TITLE_MAX + 1), body: "b" }),
      /at most/
    );
    expect400(
      () => parsePushInput(adminPushSchema, { title: "a", body: "x".repeat(PUSH_BODY_MAX + 1) }),
      /at most/
    );
  });

  it("rejects an unknown sendType", () => {
    expect400(() => parsePushInput(adminPushSchema, { sendType: "ADMIN", title: "a", body: "b" }), /sendType/);
  });
});

describe("merchantPushSchema", () => {
  const fromDashboard = {
    message: "20% off today",
    minPoints: 0,
    segment: "all_customer",
    radius: 5,
    lat: 31.52,
    lng: 74.35,
  };

  it("accepts what the business dashboard sends", () => {
    expect(parsePushInput(merchantPushSchema, fromDashboard)).toEqual(fromDashboard);
  });

  it("turns numeric strings into numbers", () => {
    const out = parsePushInput(merchantPushSchema, { ...fromDashboard, minPoints: "100", radius: "10" });
    expect(out.minPoints).toBe(100);
    expect(out.radius).toBe(10);
  });

  it("rejects a non-numeric minPoints (used to let every customer through)", () => {
    expect400(() => parsePushInput(merchantPushSchema, { ...fromDashboard, minPoints: "abc" }), /minPoints/);
  });

  it("rejects a Mongo operator as segment", () => {
    expect400(
      () => parsePushInput(merchantPushSchema, { ...fromDashboard, segment: { $ne: null } }),
      /segment/
    );
  });

  it("requires a message", () => {
    expect400(() => parsePushInput(merchantPushSchema, { ...fromDashboard, message: "" }), /message/);
  });

  it("rejects out-of-range coordinates", () => {
    expect400(() => parsePushInput(merchantPushSchema, { ...fromDashboard, lat: 120 }), /lat/);
  });

  it("drops unknown fields", () => {
    const out = parsePushInput(merchantPushSchema, { ...fromDashboard, $where: "1", extra: 1 });
    expect(out).not.toHaveProperty("$where");
    expect(out).not.toHaveProperty("extra");
  });
});
