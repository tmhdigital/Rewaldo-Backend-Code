import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_SENDS,
  OTP_SEND_WINDOW_MS,
  OTP_TTL_MS,
  consumeOtp,
  otpSecondsLeft,
  planOtpSend,
} from "../utils/otpGuard";

const NOW = 1_800_000_000_000;

describe("otpGuard.planOtpSend", () => {
  it("issues a 6-digit code valid for 3 minutes when none is active", () => {
    const plan = planOtpSend(null, null, NOW);
    expect(plan.cooldown).toBe(false);
    if (plan.cooldown) return;
    expect(plan.otp).toBeGreaterThanOrEqual(100000);
    expect(plan.otp).toBeLessThanOrEqual(999999);
    expect(plan.expireAt.getTime()).toBe(NOW + OTP_TTL_MS);
    expect(plan.counters).toEqual({
      otpAttempts: 0,
      otpSendCount: 1,
      otpWindowStart: new Date(NOW),
    });
  });

  it("gives no new code while the current one is valid (cooldown)", () => {
    const active = { code: 123456, expireAt: new Date(NOW + 90_000) };
    const plan = planOtpSend(active, { otpSendCount: 1, otpWindowStart: new Date(NOW) }, NOW);
    expect(plan).toEqual({ cooldown: true, retryAfterSeconds: 90 });
  });

  it("allows a new code once the old one expired", () => {
    const expired = { code: 123456, expireAt: new Date(NOW - 1) };
    const plan = planOtpSend(expired, { otpSendCount: 1, otpWindowStart: new Date(NOW) }, NOW);
    expect(plan.cooldown).toBe(false);
    if (!plan.cooldown) expect(plan.counters.otpSendCount).toBe(2);
  });

  it("blocks the 6th code within 24 hours", () => {
    expect(() =>
      planOtpSend(null, { otpSendCount: OTP_MAX_SENDS, otpWindowStart: new Date(NOW - 1000) }, NOW)
    ).toThrow("Too many code requests");
  });

  it("starts a new 24 hour window after the old one ends", () => {
    const plan = planOtpSend(
      null,
      { otpSendCount: OTP_MAX_SENDS, otpWindowStart: new Date(NOW - OTP_SEND_WINDOW_MS - 1) },
      NOW
    );
    expect(plan.cooldown).toBe(false);
    if (!plan.cooldown) expect(plan.counters.otpSendCount).toBe(1);
  });
});

describe("otpGuard.otpSecondsLeft", () => {
  it("is 0 for a missing, cancelled or expired code", () => {
    expect(otpSecondsLeft(null, NOW)).toBe(0);
    expect(otpSecondsLeft({ code: null, expireAt: new Date(NOW + 5000) }, NOW)).toBe(0);
    expect(otpSecondsLeft({ code: 111111, expireAt: new Date(NOW - 5000) }, NOW)).toBe(0);
  });
});

describe("otpGuard.consumeOtp", () => {
  const valid = { code: 654321, expireAt: new Date(NOW + 60_000) };

  const counter = (start = 0) => {
    let attempts = start;
    const cancel = jest.fn().mockResolvedValue(undefined);
    const reserve = jest.fn(async () => {
      if (attempts >= OTP_MAX_ATTEMPTS) return null;
      attempts += 1;
      return attempts;
    });
    return { reserve, cancel };
  };

  it("accepts the right code", async () => {
    const c = counter();
    await expect(consumeOtp({ otp: valid, given: 654321, now: NOW, ...c })).resolves.toBeUndefined();
    expect(c.cancel).not.toHaveBeenCalled();
  });

  it("rejects a wrong code", async () => {
    const c = counter();
    await expect(consumeOtp({ otp: valid, given: 111111, now: NOW, ...c })).rejects.toThrow(
      "You provided wrong OTP"
    );
  });

  it("cancels the code on the 5th wrong attempt; even the right code fails after", async () => {
    const c = counter();
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i++) {
      await expect(consumeOtp({ otp: valid, given: 111111, now: NOW, ...c })).rejects.toThrow(
        "You provided wrong OTP"
      );
    }
    await expect(consumeOtp({ otp: valid, given: 111111, now: NOW, ...c })).rejects.toThrow(
      "Too many wrong attempts"
    );
    expect(c.cancel).toHaveBeenCalled();
    await expect(consumeOtp({ otp: valid, given: 654321, now: NOW, ...c })).rejects.toThrow(
      "Too many wrong attempts"
    );
  });

  it("rejects an expired or missing code without counting an attempt", async () => {
    const c = counter();
    await expect(
      consumeOtp({ otp: { code: 654321, expireAt: new Date(NOW - 1) }, given: 654321, now: NOW, ...c })
    ).rejects.toThrow("OTP already expired");
    await expect(consumeOtp({ otp: null, given: 654321, now: NOW, ...c })).rejects.toThrow(
      "Please request a new code."
    );
    expect(c.reserve).not.toHaveBeenCalled();
  });
});
