import express from "express";
import { PushController } from "./push.controller";
import auth from "../../middlewares/auth";
import { USER_ROLES } from "../../../enums/user";
import fileUploadHandler from "../../middlewares/fileUploaderHandler";
import {
  adminPushRateLimit,
  merchantPushRateLimit,
} from "../../middlewares/rateLimiter";

const router = express.Router();

// Admin send push
// Optional image (field "image", JPG/PNG up to 5 MB), same upload as promos
router.post(
  "/admin/notify",
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  adminPushRateLimit,
  fileUploadHandler(),
  PushController.sendNotificationToAll
);
// Admin push history
// Super Admin only (not Admin / View Admin)
router.get("/admin/history", auth(USER_ROLES.SUPER_ADMIN), PushController.getAdminPushHistory);
// Merchant send promotion push (rate limited per merchant: hourly + daily)
router.post(
  "/merchant/notify",
  auth(USER_ROLES.MERCHANT, USER_ROLES.ADMIN_MERCHANT),
  ...merchantPushRateLimit,
  fileUploadHandler(), // multer for image
  PushController.sendMerchantPromotion
);

export const PushRoutes = router;
