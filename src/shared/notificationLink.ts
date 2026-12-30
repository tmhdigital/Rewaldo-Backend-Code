import { Types } from "mongoose";

/**
 * Which app screen a notification opens when the user taps it (the push or
 * the row in the notification list). Saved in the notification's metadata,
 * so it reaches the app in the push data and in the list API.
 *
 * A notification without a `screen` opens the notification list.
 */
export const NotificationScreen = {
  /** Customer app: merchant details page. Needs `merchantId`. */
  MERCHANT: "merchant",
  /** Customer app: the merchant's Points & Tiers. Needs `merchantId`. */
  POINTS_TIER: "points_tier",
  /** Customer app: one promotion. Needs `promotionId` and `merchantId`. */
  PROMOTION: "promotion",
  /** Customer app: the card's points history. Needs `digitalCardId` and `merchantId`. */
  POINTS_HISTORY: "points_history",
  /** Customer app: My Membership. */
  MEMBERSHIP: "membership",
  /** Customer app: Refer Friends. */
  REFERRAL: "referral",
  /** Terms & Conditions (each app opens its own). */
  TERMS: "terms",
  /** Privacy Policy (each app opens its own). */
  PRIVACY: "privacy",
} as const;

export type NotificationScreenName =
  (typeof NotificationScreen)[keyof typeof NotificationScreen];

export const notificationLink = {
  merchant: (merchantId: string | Types.ObjectId) => ({
    screen: NotificationScreen.MERCHANT,
    merchantId: String(merchantId),
  }),
  pointsTier: (merchantId: string | Types.ObjectId) => ({
    screen: NotificationScreen.POINTS_TIER,
    merchantId: String(merchantId),
  }),
  promotion: (
    merchantId: string | Types.ObjectId,
    promotionId: string | Types.ObjectId
  ) => ({
    screen: NotificationScreen.PROMOTION,
    merchantId: String(merchantId),
    promotionId: String(promotionId),
  }),
  pointsHistory: (card: {
    merchantId: string | Types.ObjectId;
    digitalCardId: string | Types.ObjectId;
    cardCode?: string;
    merchantName?: string;
    image?: string;
  }) => ({
    screen: NotificationScreen.POINTS_HISTORY,
    merchantId: String(card.merchantId),
    digitalCardId: String(card.digitalCardId),
    cardCode: card.cardCode || "",
    merchantName: card.merchantName || "",
    image: card.image || "",
  }),
  membership: () => ({ screen: NotificationScreen.MEMBERSHIP }),
  referral: () => ({ screen: NotificationScreen.REFERRAL }),
  terms: () => ({ screen: NotificationScreen.TERMS }),
  privacy: () => ({ screen: NotificationScreen.PRIVACY }),
};
