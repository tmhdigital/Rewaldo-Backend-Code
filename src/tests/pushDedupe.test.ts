jest.mock("../config/redisClients", () => ({ pubClient: { isReady: false } }));
jest.mock("../shared/logger", () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import { claimPush, pushDedupeKey, releasePush } from "../helpers/pushDedupe";

describe("push duplicate guard (memory mode)", () => {
  it("lets the first send through and refuses the same one right after", async () => {
    const key = pushDedupeKey({ kind: "admin", adminId: "a1", title: "Hi", body: "x" });
    expect(await claimPush(key)).toBe(true);
    expect(await claimPush(key)).toBe(false);
  });

  it("allows it again once released (failed send / nobody matched)", async () => {
    const key = pushDedupeKey({ kind: "admin", adminId: "a2", title: "Hi", body: "x" });
    expect(await claimPush(key)).toBe(true);
    await releasePush(key);
    expect(await claimPush(key)).toBe(true);
  });

  it("gives the same key regardless of field order, and a different key for different content", () => {
    const a = pushDedupeKey({ title: "Hi", body: "x", filters: { radius: 5 } });
    const b = pushDedupeKey({ body: "x", filters: { radius: 5 }, title: "Hi" });
    const c = pushDedupeKey({ title: "Hi", body: "x", filters: { radius: 6 } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
