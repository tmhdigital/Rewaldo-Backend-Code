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
  membership: () => ({ screen: NotificationScreen.MEMBERSHIP }),
  referral: () => ({ screen: NotificationScreen.REFERRAL }),
  terms: () => ({ screen: NotificationScreen.TERMS }),
  privacy: () => ({ screen: NotificationScreen.PRIVACY }),
};
