// Membership (subscription) ke audit logs. Subscription kai jagah se banti
// hai (free plan, Stripe, KuickPay, sales rep), is liye "started" log model
// ke post-save hook se likha jata hai: ek jagah, sab raste cover.

import { logger } from "../../../shared/logger";
import { Package } from "../package/package.model";
import { auditLog } from "./audit.helper";

type SubscriptionLike = {
  _id: unknown;
  user: unknown;
  package: unknown;
  price?: number;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  source?: string;
};

const packageTitle = async (pkg: unknown): Promise<string> => {
  if (pkg && typeof pkg === "object" && "title" in (pkg as any)) {
    return String((pkg as any).title);
  }
  const found: any = await Package.findById(String(pkg)).select("title").lean();
  return found?.title || "Membership";
};

export const auditMembershipStarted = (sub: SubscriptionLike): void => {
  setImmediate(async () => {
    try {
      const title = await packageTitle(sub.package);
      auditLog(null, {
        action: "MEMBERSHIP_STARTED",
        actor: { userId: String(sub.user) },
        target: { kind: "Subscription", id: String(sub._id), name: title },
        details: ({ actorName }) =>
          `${actorName} subscribed to "${title}"${sub.price ? ` (Rs. ${sub.price})` : " (free)"}`,
        metadata: {
          package: title,
          price: sub.price,
          startDate: sub.currentPeriodStart,
          endDate: sub.currentPeriodEnd,
          source: sub.source,
        },
      });
    } catch (error: any) {
      logger.error(`[AUDIT] membership started log nahi bana: ${error?.message}`);
    }
  });
};

export const auditMembershipExpired = (sub: SubscriptionLike): void => {
  setImmediate(async () => {
    try {
      const title = await packageTitle(sub.package);
      auditLog(null, {
        action: "MEMBERSHIP_EXPIRED",
        actor: { userId: String(sub.user) },
        target: { kind: "Subscription", id: String(sub._id), name: title },
        details: ({ actorName }) => `${actorName}'s "${title}" membership expired`,
        metadata: { triggeredBy: "System", package: title, endDate: sub.currentPeriodEnd },
      });
    } catch (error: any) {
      logger.error(`[AUDIT] membership expired log nahi bana: ${error?.message}`);
    }
  });
};
