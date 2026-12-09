import bcrypt from "bcrypt";
import * as crypto from "crypto";
import { USER_STATUS } from "../../../enums/user";

export const ACCOUNT_BLOCKED_MESSAGE =
  "Your account has been suspended or deleted. Please contact support.";

/**
 * Accounts that must not get or use tokens: deleted, suspended or blocked.
 * INACTIVE is allowed on purpose: a new merchant is INACTIVE until approval
 * and still finishes onboarding (location, shop info) with its token.
 */
export const isAccountBlocked = (
  user: { isDeleted?: boolean; status?: string } | null | undefined
): boolean =>
  !!user &&
  (user.isDeleted === true ||
    user.status === USER_STATUS.SUSPENDED ||
    user.status === USER_STATUS.BLOCK);

/**
 * Does the token's sessionId match the user's stored one? New sessions store
 * a SHA-256 hash, older ones a bcrypt hash. Same check as the auth middleware.
 */
export const sessionMatches = async (
  incoming: string | undefined,
  stored: string | undefined | null
): Promise<boolean> => {
  if (!incoming || !stored) return false;
  if (stored.startsWith("$2")) return bcrypt.compare(incoming, stored);
  return stored === crypto.createHash("sha256").update(incoming).digest("hex");
};
