const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Admin panel sends from/to as YYYY-MM-DD. Treat those as whole UTC days so the
// result doesn't depend on the server's local timezone. Full timestamps are used as-is.
export const buildCreatedAtRange = (
  from?: string,
  to?: string
): Record<string, Date> => {
  const range: Record<string, Date> = {};

  if (from) {
    const d = new Date(DATE_ONLY.test(from) ? `${from}T00:00:00.000Z` : from);
    if (!isNaN(d.getTime())) range.$gte = d;
  }

  if (to) {
    const isDateOnly = DATE_ONLY.test(to);
    const d = new Date(isDateOnly ? `${to}T00:00:00.000Z` : to);
    if (!isNaN(d.getTime())) {
      if (isDateOnly) d.setUTCHours(23, 59, 59, 999);
      range.$lte = d;
    }
  }

  return range;
};
