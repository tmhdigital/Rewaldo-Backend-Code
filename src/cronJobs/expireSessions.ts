import { logger } from "../shared/logger";
import { expireInactiveSessions } from "../app/modules/auditLog/userSession.service";

// Jo login session lambe arse se istemal nahi hua use "expired" mark karta
// hai. Kuch delete nahi hota.
export const expireSessionsJob = async () => {
  const count = await expireInactiveSessions();
  logger.info(`[CRON] ${count} inactive session(s) marked expired`);
};
