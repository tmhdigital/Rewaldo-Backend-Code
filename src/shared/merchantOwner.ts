import { USER_ROLES } from "../enums/user";

/**
 * The id of the merchant (business owner) a logged-in merchant user acts for.
 *
 * - Main merchant (MERCHANT): their own id.
 * - Merchant staff (isSubMerchant, e.g. ADMIN_MERCHANT): the owner's id saved
 *   in their account as `merchantId`.
 *
 * Customers' cards, segments and quotas belong to the owner, so staff must
 * use the owner's id, never their own. Returns null when it cannot be told
 * (no user, or a staff account without a merchantId).
 */
export const merchantOwnerId = (user: any): string | null => {
  if (!user) return null;

  const isStaff =
    Boolean(user.isSubMerchant) || user.role === USER_ROLES.ADMIN_MERCHANT;
  if (isStaff) return user.merchantId ? String(user.merchantId) : null;

  const id = user._id ?? user.id;
  return id ? String(id) : null;
};
