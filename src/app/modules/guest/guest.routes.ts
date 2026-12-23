// Guest mode routes: NO auth() on purpose. Only public browsing data and
// guest Contact Us / App Feedback. Member routes are unchanged.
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
import {
  guestContactValidation,
  guestFeedbackValidation,
  guestIdParamValidation,
} from "./guest.validation";

const router = express.Router();

// The app sends a random per-install id; IP + device keeps people behind one
// mobile-network IP (CGNAT) from blocking each other.
const guestKey = (req: Request) => {
  const device = String(req.headers["x-device-id"] ?? "")
    .replace(/[^a-zA-Z0-9-]/g, "")
    .slice(0, 64);
  return `${clientIpKey(req)}|${device}`;
};

const limiter = (
  prefix: string,
  windowMs: number,
  max: number,
  message: string,
  // Rejected (4xx/5xx) submissions do not use up the quota
  skipFailedRequests = false
) =>
  lazyLimiter(() =>
    rateLimit({
      windowMs,
      max,
      standardHeaders: true,
      legacyHeaders: false,
      store: createRedisStore(prefix),
      skipFailedRequests,
      passOnStoreError: true,
      validate: { creationStack: false },
      keyGenerator: guestKey,
      message: { success: false, message },
    })
  );

// Browsing: 120 requests a minute
const browseLimiter = limiter(
  "rl:guest:",
  60 * 1000,
  120,
  "Too many requests, please slow down."
);
// Contact Us / Feedback: 3 an hour per device
const contactLimiter = limiter(
  "rl:guest-contact:",
  60 * 60 * 1000,
  3,
  "You have sent a lot of messages. Please try again later.",
  true
);
const feedbackLimiter = limiter(
  "rl:guest-feedback:",
  60 * 60 * 1000,
  3,
  "You have sent a lot of feedback. Please try again later.",
  true
);

// Per IP only, so rotating the device id does not get around the limits above.
// Skipped when the proxy did not pass the client IP (same rule as authIpLimiter).
const writeIpLimiter = lazyLimiter(() =>
  rateLimit({
    skip: (req) => isPrivateIp(clientIp(req)),
    keyGenerator: clientIpKey,
    windowMs: 60 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    store: createRedisStore("rl:guest-write-ip:"),
    skipFailedRequests: true,
    passOnStoreError: true,
    validate: { creationStack: false },
    message: { success: false, message: "Too many requests, please try again later." },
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

router.post(
  "/contact",
  writeIpLimiter,
  contactLimiter,
  validateRequest(guestContactValidation),
  GuestController.createContact
);
router.post(
  "/app-feedback",
  writeIpLimiter,
  feedbackLimiter,
  validateRequest(guestFeedbackValidation),
  GuestController.createFeedback
);

export const GuestRoutes = router;
