import express from "express";
import auth from "../../middlewares/auth";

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

router.post("/test", auth(), NotificationController.sendTestNotification);
router.post("/sales-rep-active-test", auth(), NotificationController.sendSalesRepActiveTestNotification);

export const NotificationRoutes = router;
