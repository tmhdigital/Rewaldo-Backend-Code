jest.mock("../config/firebase", () => ({
  __esModule: true,
  default: { messaging: jest.fn() },
}));
jest.mock("../app/modules/user/user.model", () => ({ User: { find: jest.fn() } }));
jest.mock("../helpers/removeInvalidFcmTokens", () => ({ removeInvalidFcmTokens: jest.fn() }));
jest.mock("../shared/logger", () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import admin from "../config/firebase";
import { User } from "../app/modules/user/user.model";
import { pushRetryConfig, pushToUsers } from "../helpers/pushHelper";

const send = jest.fn();
const userIds = (n: number) =>
  Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, "0"));

const usersWithTokens = (count: number) => {
  const users = Array.from({ length: count }, (_, i) => ({ fcmToken: `t${i}` }));
  (User.find as jest.Mock).mockImplementation(() => ({
    select: () => ({ lean: async () => users.splice(0, 1000) }),
  }));
};

const ok = (tokens: string[]) => ({
  successCount: tokens.length,
  failureCount: 0,
  responses: tokens.map(() => ({ success: true })),
});

beforeEach(() => {
  pushRetryConfig.delaysMs = [0, 0];
  (admin.messaging as jest.Mock).mockReturnValue({ sendEachForMulticast: send });
});

describe("pushToUsers", () => {
  it("sends in batches of 500 tokens", async () => {
    usersWithTokens(1200);
    send.mockImplementation(async (m) => ok(m.tokens));

    const result = await pushToUsers(userIds(1200), { title: "t", body: "b" });

    expect(send.mock.calls.map(([m]) => m.tokens.length)).toEqual([500, 500, 200]);
    expect(result).toEqual({ successCount: 1200, failureCount: 0 });
  });

  it("retries only the tokens that failed with a temporary error", async () => {
    usersWithTokens(2);
    send
      .mockResolvedValueOnce({
        successCount: 1,
        failureCount: 1,
        responses: [{ success: true }, { success: false, error: { code: "messaging/unavailable" } }],
      })
      .mockImplementation(async (m) => ok(m.tokens));

    const result = await pushToUsers(userIds(2), { title: "t", body: "b" });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].tokens).toEqual(["t1"]);
    expect(result).toEqual({ successCount: 2, failureCount: 0 });
  });

  it("does not retry a dead token", async () => {
    usersWithTokens(1);
    send.mockResolvedValue({
      successCount: 0,
      failureCount: 1,
      responses: [{ success: false, error: { code: "messaging/registration-token-not-registered" } }],
    });

    const result = await pushToUsers(userIds(1), { title: "t", body: "b" });

    expect(send).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ successCount: 0, failureCount: 1 });
  });

  it("retries a batch whose call throws, then counts it failed (3 attempts)", async () => {
    usersWithTokens(3);
    send.mockRejectedValue(new Error("network"));

    const result = await pushToUsers(userIds(3), { title: "t", body: "b" });

    expect(send).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ successCount: 0, failureCount: 3 });
  });

  it("never throws", async () => {
    (User.find as jest.Mock).mockImplementation(() => {
      throw new Error("db down");
    });
    await expect(pushToUsers(userIds(1), { title: "t", body: "b" })).resolves.toEqual({
      successCount: 0,
      failureCount: 0,
    });
  });
});
