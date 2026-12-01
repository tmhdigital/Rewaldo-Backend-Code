import {
  isPackageDuration,
  PACKAGE_DURATION_LENGTH,
} from "../app/modules/package/package.constant";

/**
 * End date of a subscription that starts at `fromDate` and lasts `duration`.
 *
 * Months use Date#setMonth and years use Date#setFullYear — exactly the
 * behaviour of the original per-duration switch, so existing plans get the
 * same end dates as before.
 */
export const calculateEndDate = (duration: string, fromDate: Date = new Date()): Date => {
  if (!isPackageDuration(duration)) {
    throw new Error("Invalid package duration");
  }

  const endDate = new Date(fromDate);
  const { unit, count } = PACKAGE_DURATION_LENGTH[duration];

  if (unit === "year") {
    endDate.setFullYear(endDate.getFullYear() + count);
  } else {
    endDate.setMonth(endDate.getMonth() + count);
  }

  return endDate;
};
