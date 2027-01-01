import { Request, RequestHandler } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { BlockList, isIP } from "net";
import { RedisStore } from "rate-limit-redis";
import { pubClient } from "../../config/redisClients";
import { logger } from "../../shared/logger";


// Only use the Redis store when Redis is actually connected.
// If the package isn't installed the import above will fail at build/boot
// time, so this stays undefined and the limiter falls back to in-memory.
const store =
  process.env.REDIS_URL && pubClient.isReady
    ? new RedisStore({
        sendCommand: (...args: string[]) => (pubClient as any).sendCommand(args),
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

// Strict limiter for auth/OTP endpoints (brute-force protection).
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,                  // 20 attempts / 15 min per IP
  standardHeaders: true,
  legacyHeaders: false,
  store,
  message: {
    success: false,
    message: "Too many attempts, please try again later.",
  },
});

/* ================= GUEST MODE HELPERS =================
   Used by guest.routes.ts only. The limiters above are unchanged. */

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

const redisReady = () => Boolean(process.env.REDIS_URL) && pubClient.isReady;

// Redis store with its own key prefix and checked at call
// time. Call it AFTER Redis has connected (e.g. lazily on first request);
// returns undefined (in-memory fallback) when Redis isn't ready.
export const createRedisStore = (prefix: string) =>
  redisReady()
    ? new RedisStore({
        sendCommand: (...args: string[]) => (pubClient as any).sendCommand(args),
        prefix,
      })
    : undefined;

// Built on the first request: routes load before Redis connects (server.ts).
// Built again once if Redis becomes ready later.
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
