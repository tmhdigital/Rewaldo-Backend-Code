// Guest mode routes: NO auth() on purpose. Read-only public
// browsing data. Member routes are unchanged.
import express, { Request } from "express";
import rateLimit from "express-rate-limit";
import {
  clientIp,
  clientIpKey,
  createRedisStore,
  isPrivateIp,
  lazyLimiter,
} from "../../middlewares/rateLimiter";
import validateRequest from "../../middlewares/validateRequest";
import { GuestController } from "./guest.controller";
import { guestIdParamValidation } from "./guest.validation";

const router = express.Router();

// The app sends a random per-install id; IP + device keeps people behind one
// mobile-network IP (CGNAT) from blocking each other.
const guestKey = (req: Request) => {
  const device = String(req.headers["x-device-id"] ?? "")
    .replace(/[^a-zA-Z0-9-]/g, "")
    .slice(0, 64);
  return `${clientIpKey(req)}|${device}`;
};

// Browsing: 120 requests a minute per device
const browseLimiter = lazyLimiter(() =>
  rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRedisStore("rl:guest:"),
    passOnStoreError: true,
    validate: { creationStack: false },
    keyGenerator: guestKey,
    message: { success: false, message: "Too many requests, please slow down." },
  })
);

// Per IP only, in front of the per-device limit: a script that sends a new
// x-device-id on every request still hits this. Generous (many phones can
// share one mobile-network IP). Skipped when the proxy did not pass the
// client IP, same rule as authIpLimiter.
const browseIpLimiter = lazyLimiter(() =>
  rateLimit({
    skip: (req) => isPrivateIp(clientIp(req)),
    keyGenerator: clientIpKey,
    windowMs: 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRedisStore("rl:guest-ip:"),
    passOnStoreError: true,
    validate: { creationStack: false },
    message: { success: false, message: "Too many requests, please slow down." },
  })
);

router.use(browseIpLimiter, browseLimiter);

router.get("/merchants", GuestController.getMerchants);
router.get("/merchants/popular", GuestController.getPopularMerchants);
router.get(
  "/merchants/:id",
  validateRequest(guestIdParamValidation),
  GuestController.getMerchantDetails
);

router.get("/promotions", GuestController.getPromotions);
router.get("/promotions/by-category", GuestController.getPromotionsByCategory);
router.get(
  "/promotions/:id",
  validateRequest(guestIdParamValidation),
  GuestController.getPromotionById
);

export const GuestRoutes = router;
