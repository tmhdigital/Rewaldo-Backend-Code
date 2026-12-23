import { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { BlockList, isIP } from "net";
import { RedisStore } from "rate-limit-redis";
import { pubClient } from "../../config/redisClients";
import { logger } from "../../shared/logger";
import { merchantOwnerId } from "../../shared/merchantOwner";

// ── Real client IP ─────────────────────────────────────────────────────
// Staging runs Cloudflare -> Render proxy -> app. With "trust proxy 1",
// req.ip is the Cloudflare edge IP, and that changes between requests, so
// one user's requests were split over many rate-limit buckets and the
// limits never triggered.
//
// clientIp() reads X-Forwarded-For from the right (the entries our own
// proxies added) and skips trusted proxy hops: private IPs (Nginx, Render)
// and Cloudflare's published ranges. The first other IP is the client.
// A client cannot fake it: entries the client sent sit LEFT of the first
// untrusted IP and are never read. Someone who bypasses Cloudflare and
// calls the origin directly is seen with their own IP.
// Cloudflare ranges: https://www.cloudflare.com/ips/ (update if they change).
const CLOUDFLARE_RANGES = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

const cloudflareList = new BlockList();
for (const cidr of CLOUDFLARE_RANGES) {
  const [network, bits] = cidr.split("/");
  cloudflareList.addSubnet(
    network,
    Number(bits),
    network.includes(":") ? "ipv6" : "ipv4"
  );
}

// "::ffff:1.2.3.4" -> "1.2.3.4", "1.2.3.4:5678" -> "1.2.3.4", "[::1]" -> "::1"
const normalizeIp = (raw: string) => {
  let ip = raw.trim();
  const bracketed = ip.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) ip = bracketed[1];
  const v4WithPort = ip.match(/^(\d+\.\d+\.\d+\.\d+):\d+$/);
  if (v4WithPort) ip = v4WithPort[1];
  return ip.replace(/^::ffff:/i, "");
};

export const isCloudflareIp = (ip: string) => {
  const family = isIP(ip);
  if (!family) return false;
  return cloudflareList.check(ip, family === 6 ? "ipv6" : "ipv4");
};

const CLIENT_IP = Symbol("clientIp");

/** The real client IP for rate limits (see the note above). */
export const clientIp = (req: Request): string => {
  const cached = (req as any)[CLIENT_IP];
  if (typeof cached === "string") return cached;

  const forwarded = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map(normalizeIp)
    .filter(Boolean)
    .reverse();

  let ip = normalizeIp(req.ip ?? req.socket?.remoteAddress ?? "");
  for (const hop of forwarded) {
    if (!isIP(hop)) break;
    ip = hop;
    if (!isPrivateIp(hop) && !isCloudflareIp(hop)) break;
  }

  (req as any)[CLIENT_IP] = ip;
  return ip;
};

/** Rate-limit key for the client IP (IPv6 grouped by /56, as the library does). */
export const clientIpKey = (req: Request) => ipKeyGenerator(clientIp(req));

const redisReady = () => Boolean(process.env.REDIS_URL) && pubClient.isReady;


// Only use the Redis store when Redis is actually connected.
// If the package isn't installed the import above will fail at build/boot
// time, so this stays undefined and the limiter falls back to in-memory.
const store =
  redisReady()
    ? new RedisStore({
        sendCommand: (...args: string[]) => (pubClient as any).sendCommand(args),
      })
    : undefined;

// Same Redis store as above, but with its own key prefix and checked at call
// time. Call it AFTER Redis has connected (e.g. lazily on first request);
// returns undefined (in-memory fallback) when Redis isn't ready.
export const createRedisStore = (prefix: string) =>
  redisReady()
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
  keyGenerator: clientIpKey,
  message: {
    success: false,
    message: "Too many requests, please slow down.",
  },
});

// ── Auth / OTP limiters ────────────────────────────────────────────────
// Built lazily on the first request: routes load before Redis connects
// (server.ts), so building at import time would always get the in-memory
// store. The shared Redis store keeps one count across PM2 workers.
//
// Each limiter is built again once when Redis becomes ready later (Redis
// connect failed at startup, or came up late). Before, a limiter built
// without Redis stayed in-memory forever: every PM2 worker / instance then
// kept its own count, so a user got N x the limit.
let warnedNoRedis = false;
export const lazyLimiter = (build: () => RequestHandler): RequestHandler => {
  let instance: RequestHandler | null = null;
  let builtWithRedis = false;
  return (req, res, next) => {
    const ready = redisReady();
    if (!instance || (!builtWithRedis && ready)) {
      instance = build();
      builtWithRedis = ready;
      if (!ready && !warnedNoRedis) {
        warnedNoRedis = true;
        logger.warn(
          "Rate limiter: Redis is not connected, using in-memory counts " +
            "(each worker/instance counts separately until Redis is ready)."
        );
      }
    }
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
    keyGenerator: (req) => `${clientIpKey(req)}|${identifierOf(req)}`,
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
    v.startsWith("169.254.") ||
    v.startsWith("100.64.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(v) ||
    /^f[cd]/i.test(v) ||
    /^fe80:/i.test(v)
  );
};

// Per IP only: 100 auth requests in 15 minutes (many accounts from one place)
export const authIpLimiter = lazyLimiter(() =>
  rateLimit({
    skip: (req) => isPrivateIp(clientIp(req)),
    keyGenerator: clientIpKey,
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
// Keyed on the logged-in user (run them AFTER auth); the merchant limiter is
// keyed on the merchant business, so the owner and all staff share one quota
// and people behind one IP do not block each other.
// Requests that fail (400 bad input, 409 duplicate, ...) are not counted.
// Limits can be changed with env variables without a code change.
const positiveEnv = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const userKey = (req: Request) => {
  const id = (req as any).user?._id ?? (req as any).user?.id;
  return id ? `u:${String(id)}` : `ip:${clientIpKey(req)}`;
};

const TOO_MANY_PUSHES = {
  success: false,
  message: "Too many notifications sent. Please try again later.",
};

/**
 * One counter per merchant business: the owner and all their staff share it.
 * Staff use the owner's id (see merchantOwnerId).
 */
export const merchantPushKey = (req: Request) => {
  const ownerId = merchantOwnerId((req as any).user);
  return ownerId ? `m:${ownerId}` : userKey(req);
};

const pushLimiter = (
  prefix: string,
  windowMs: number,
  max: number,
  keyGenerator: (req: Request) => string = userKey
) =>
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
      keyGenerator,
      message: TOO_MANY_PUSHES,
    })
  );

/**
 * Merchant promotion push: default 5 per hour for the whole business (owner
 * and staff together). Change with MERCHANT_PUSH_HOURLY_LIMIT.
 */
export const merchantPushRateLimit: RequestHandler[] = [
  pushLimiter(
    "rl:push-merchant-biz-hour:",
    60 * 60 * 1000,
    positiveEnv("MERCHANT_PUSH_HOURLY_LIMIT", 5),
    merchantPushKey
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
