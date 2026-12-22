import { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { pubClient } from "../../config/redisClients";


// Only use the Redis store when Redis is actually connected.
// If the package isn't installed the import above will fail at build/boot
// time, so this stays undefined and the limiter falls back to in-memory.
const store =
  process.env.REDIS_URL && pubClient.isReady
    ? new RedisStore({
        sendCommand: (...args: string[]) => (pubClient as any).sendCommand(args),
      })
    : undefined;

// Same Redis store as above, but with its own key prefix and checked at call
// time. Call it AFTER Redis has connected (e.g. lazily on first request);
// returns undefined (in-memory fallback) when Redis isn't ready.
export const createRedisStore = (prefix: string) =>
  process.env.REDIS_URL && pubClient.isReady
    ? new RedisStore({
        sendCommand: (...args: string[]) => (pubClient as any).sendCommand(args),
        prefix,
      })
    : undefined;

// General API limiter — generous, meant to catch abuse/storms, not normal use.
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,            // 120 req/min per IP — tune to your traffic
  standardHeaders: true,
  legacyHeaders: false,
  store,
  message: {
    success: false,
    message: "Too many requests, please slow down.",
  },
});

// ── Auth / OTP limiters ────────────────────────────────────────────────
// Built lazily on the first request: routes load before Redis connects
// (server.ts), so building at import time would always get the in-memory
// store. The shared Redis store keeps one count across PM2 workers.
export const lazyLimiter = (build: () => RequestHandler): RequestHandler => {
  let instance: RequestHandler | null = null;
  return (req, res, next) => {
    if (!instance) instance = build();
    return instance(req, res, next);
  };
};

const TOO_MANY_ATTEMPTS = {
  success: false,
  message: "Too many attempts, please try again later.",
};

// The email/phone a request is about (login, OTP, forgot password, signup)
const identifierOf = (req: Request) =>
  String(req.body?.identifier ?? req.body?.email ?? req.body?.phone ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 100);

// Per IP + email/phone: 20 attempts in 15 minutes on one account.
// Keyed with the identifier too, so many users behind one mobile-network IP
// (CGNAT) do not block each other.
export const authLimiter = lazyLimiter(() =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRedisStore("rl:auth:"),
    passOnStoreError: true,
    validate: { creationStack: false },
    keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? "")}|${identifierOf(req)}`,
    message: TOO_MANY_ATTEMPTS,
  })
);

// A private / loopback req.ip means the proxy did not pass the client IP
// (X-Forwarded-For missing): then every user would share one IP, so the
// IP-only limit is skipped instead of blocking everyone.
export const isPrivateIp = (ip?: string) => {
  if (!ip) return true;
  const v = ip.replace(/^::ffff:/, "");
  return (
    v === "::1" ||
    v.startsWith("127.") ||
    v.startsWith("10.") ||
    v.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(v) ||
    /^f[cd]/i.test(v)
  );
};

// Per IP only: 100 auth requests in 15 minutes (many accounts from one place)
export const authIpLimiter = lazyLimiter(() =>
  rateLimit({
    skip: (req) => isPrivateIp(req.ip),
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRedisStore("rl:auth-ip:"),
    passOnStoreError: true,
    validate: { creationStack: false },
    message: TOO_MANY_ATTEMPTS,
  })
);

/** Both auth limiters, for public login / OTP / signup routes. */
export const authRateLimit: RequestHandler[] = [authIpLimiter, authLimiter];

// ── Push notification limiters ─────────────────────────────────────────
// Keyed on the logged-in user (run them AFTER auth), so one merchant cannot
// spam their customers and staff behind one IP do not block each other.
// Requests that fail (400 bad input, 409 duplicate, ...) are not counted.
// Limits can be changed with env variables without a code change.
const positiveEnv = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const userKey = (req: Request) => {
  const id = (req as any).user?._id ?? (req as any).user?.id;
  return id ? `u:${String(id)}` : `ip:${ipKeyGenerator(req.ip ?? "")}`;
};

const TOO_MANY_PUSHES = {
  success: false,
  message: "Too many notifications sent. Please try again later.",
};

const pushLimiter = (prefix: string, windowMs: number, max: number) =>
  lazyLimiter(() =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      store: createRedisStore(prefix),
      passOnStoreError: true,
      skipFailedRequests: true,
      validate: { creationStack: false },
      keyGenerator: userKey,
      message: TOO_MANY_PUSHES,
    })
  );

/** Merchant promotion push: per hour + daily quota (default 10 / hour, 30 / day). */
export const merchantPushRateLimit: RequestHandler[] = [
  pushLimiter(
    "rl:push-merchant-hour:",
    60 * 60 * 1000,
    positiveEnv("MERCHANT_PUSH_HOURLY_LIMIT", 10)
  ),
  pushLimiter(
    "rl:push-merchant-day:",
    24 * 60 * 60 * 1000,
    positiveEnv("MERCHANT_PUSH_DAILY_LIMIT", 30)
  ),
];

/** Admin broadcast push (default 30 / hour per admin). */
export const adminPushRateLimit = pushLimiter(
  "rl:push-admin-hour:",
  60 * 60 * 1000,
  positiveEnv("ADMIN_PUSH_HOURLY_LIMIT", 30)
);

/** Test notification endpoints (non-production only): 10 / minute. */
export const testNotificationRateLimit = pushLimiter(
  "rl:push-test:",
  60 * 1000,
  10
);
