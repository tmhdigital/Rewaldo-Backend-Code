/**
 * Membership plan durations — SINGLE SOURCE OF TRUTH.
 *
 * Used by the Package model enum, the create/update request validation, the
 * IPackage type and the expiry calculation (helpers/dateHelper.ts).
 * To add a duration: add it here and give it a length in
 * PACKAGE_DURATION_LENGTH below. The admin dashboard dropdown
 * (EditModal.jsx) lists the same values.
 */
export const PACKAGE_DURATIONS = [
  "1 month",
  "2 months",
  "4 months",
  "8 months",
  "1 year",
] as const;

export type PackageDuration = (typeof PACKAGE_DURATIONS)[number];

/** How long each duration lasts, used to compute the subscription end date. */
export const PACKAGE_DURATION_LENGTH: Record<
  PackageDuration,
  { unit: "month" | "year"; count: number }
> = {
  "1 month": { unit: "month", count: 1 },
  "2 months": { unit: "month", count: 2 },
  "4 months": { unit: "month", count: 4 },
  "8 months": { unit: "month", count: 8 },
  "1 year": { unit: "year", count: 1 },
};

export const isPackageDuration = (value: unknown): value is PackageDuration =>
  typeof value === "string" &&
  (PACKAGE_DURATIONS as readonly string[]).includes(value);
