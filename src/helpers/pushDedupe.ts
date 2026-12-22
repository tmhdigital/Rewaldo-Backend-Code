// src/helpers/pushDedupe.ts
//
// Stops the same push from being sent twice (double click, or a retry after
// a timeout). The first request claims a key for a few minutes; an identical
// request in that time is refused. The key is released when the send fails
// or matches nobody, so a real retry still works.
//
// Uses Redis when it is ready (shared by all PM2 workers), otherwise a
// per-process memory map.

import crypto from "crypto";
import { pubClient } from "../config/redisClients";
import { logger } from "../shared/logger";

const positiveEnv = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** How long an identical push is refused (default 5 minutes). */
export const PUSH_DUPLICATE_WINDOW_SECONDS = positiveEnv(
  "PUSH_DUPLICATE_WINDOW_SECONDS",
  300
);

const memory = new Map<string, number>(); // key -> expires at (ms)

const redisReady = () => !!process.env.REDIS_URL && pubClient.isReady;

/** Stable key for one push: who sends it + everything that defines it. */
export const pushDedupeKey = (parts: Record<string, unknown>) =>
  "push:dedupe:" +
  crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        Object.keys(parts)
          .sort()
          .map((k) => [k, parts[k] ?? null])
      )
    )
    .digest("hex");

/** True when this caller may send; false when the same push was just sent. */
export const claimPush = async (
  key: string,
  ttlSeconds = PUSH_DUPLICATE_WINDOW_SECONDS
): Promise<boolean> => {
  if (redisReady()) {
    try {
      const res = await pubClient.set(key, "1", {
        condition: "NX",
        expiration: { type: "EX", value: ttlSeconds },
      });
      return res === "OK";
    } catch (err) {
      logger.error("Push dedupe (Redis) failed; using memory", err);
    }
  }

  const now = Date.now();
  for (const [k, expiresAt] of memory) if (expiresAt <= now) memory.delete(k);
  if (memory.has(key)) return false;
  memory.set(key, now + ttlSeconds * 1000);
  return true;
};

/** Frees the key, so the same push can be sent again at once. */
export const releasePush = async (key: string) => {
  memory.delete(key);
  if (redisReady()) {
    await pubClient.del(key).catch(() => undefined);
  }
};
