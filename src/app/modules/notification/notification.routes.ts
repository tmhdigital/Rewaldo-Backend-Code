import express from "express";
import auth from "../../middlewares/auth";
import config from "../../../config";
import { testNotificationRateLimit } from "../../middlewares/rateLimiter";

import { NotificationController } from "./notification.controller";

const router = express.Router();

router.get("/", auth(), NotificationController.getMyNotification);
router.get(
  "/unread-count",
  auth(),
  NotificationController.getUnreadNotificationCount
);

// Read all (kept for older app versions) / read one
router.patch("/read", auth(), NotificationController.readMyNotifications);
router.patch("/:id/read", auth(), NotificationController.readSingleNotification);

// Delete all / delete one (hidden for this user only; kept in the database)
router.delete("/", auth(), NotificationController.deleteAllNotifications);
router.delete("/:id", auth(), NotificationController.deleteSingleNotification);

// Test endpoints: development / staging only. In production they are not
// registered at all (404), so they cannot be used to flood notifications.
if (config.node_env !== "production") {
  router.post(
    "/test",
    auth(),
    testNotificationRateLimit,
    NotificationController.sendTestNotification
  );
  router.post(
    "/sales-rep-active-test",
    auth(),
    testNotificationRateLimit,
    NotificationController.sendSalesRepActiveTestNotification
  );
}

export const NotificationRoutes = router;
