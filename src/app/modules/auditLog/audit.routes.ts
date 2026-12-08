import express from "express";
import auth from "../../middlewares/auth";
import { USER_ROLES } from "../../../enums/user";
import { AuditController } from "./audit.controller";

const router = express.Router();

// Sirf read: logs edit ya delete karne ka koi API nahi hai.

router.get(
  "/audit-logs",
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  AuditController.getAuditLogs
);

router.get(
  "/audit-log/tier",
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  AuditController.getAuditLogTier
);

// "/audit-logs/:id" se pehle, warna "user" id ban jata
router.get("/audit-logs/user", auth(), AuditController.getAuditLogsByUser);

router.get(
  "/audit-logs/:id",
  auth(USER_ROLES.ADMIN, USER_ROLES.SUPER_ADMIN),
  AuditController.getAuditLogById
);

export const AuditRoutes = router;
