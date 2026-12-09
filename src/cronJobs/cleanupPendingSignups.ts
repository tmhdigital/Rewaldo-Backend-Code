import { logger } from "../shared/logger";
import { PendingSignup } from "../app/modules/user/pendingSignup.model";

const PENDING_SIGNUP_TTL_MS = 24 * 60 * 60 * 1000;

// Signups whose OTP was never verified and that were not touched for 24
// hours. They never became users, so nothing else refers to them.
export const cleanupPendingSignupsJob = async () => {
  const cutoff = new Date(Date.now() - PENDING_SIGNUP_TTL_MS);
  const { deletedCount } = await PendingSignup.deleteMany({
    updatedAt: { $lt: cutoff },
  });
  logger.info(`[CRON] ${deletedCount ?? 0} abandoned pending signup(s) removed`);
};
