// Order of the customer Merchants list.
// Guests: phone location sent -> nearest first, with distance (km); else A–Z.
// Members choose (`sort`): nearest, az, top, popular, newest. Default nearest;
// nearest without a location -> A–Z.
// No radius: merchants without a saved location come last, A–Z.
// Distances are calculated here (straight line). No Google API.
import { User } from "../app/modules/user/user.model";
import { Rating } from "../app/modules/customer/rating/rating.model";
import { Sell } from "../app/modules/merchant/merchantSellManagement/merchantSellManagement.model";
import { cacheGet, cacheSet } from "../utils/cache.util";

export type GeoPoint = { lat: number; lng: number };

export const A_TO_Z_SORT = "businessName _id";
export const A_TO_Z_COLLATION = { locale: "en", strength: 2 };
export const NEWEST_SORT = "-createdAt -_id";

export type MerchantSort = "nearest" | "az" | "top" | "popular" | "newest";
const MERCHANT_SORTS: MerchantSort[] = ["nearest", "az", "top", "popular", "newest"];

/** The order to use; anything unknown -> nearest, or A–Z without a location. */
export const toMerchantSort = (sort: unknown, hasLocation: boolean): MerchantSort => {
  const wanted = MERCHANT_SORTS.find((s) => s === sort) ?? "nearest";
  return wanted === "nearest" && !hasLocation ? "az" : wanted;
};

const toCoord = (v: unknown, limit: number) => {
  if (v === undefined || v === null || v === "" || typeof v === "object") {
    return undefined;
  }
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
};

/** Both values valid -> point; anything else (also 0,0) -> undefined. */
export const toGeoPoint = (lat: unknown, lng: unknown): GeoPoint | undefined => {
  const la = toCoord(lat, 90);
  const ln = toCoord(lng, 180);
  if (la === undefined || ln === undefined || (la === 0 && ln === 0)) {
    return undefined;
  }
  return { lat: la, lng: ln };
};

/** Straight-line distance in km (haversine). */
export const distanceKm = (a: GeoPoint, b: GeoPoint) => {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
};

type Row = {
  _id: any;
  businessName?: string | null;
  location?: { coordinates?: number[] } | null;
};

/** A–Z, same order every time for equal names. */
const byName = (a: Row, b: Row) =>
  (a.businessName ?? "").localeCompare(b.businessName ?? "", "en", {
    sensitivity: "base",
  }) || String(a._id).localeCompare(String(b._id));

/** Nearest first; no saved location ([0,0] or missing) last, A–Z. */
export const sortByDistance = <T extends Row>(rows: T[], from: GeoPoint) =>
  rows
    .map((row) => {
      // GeoJSON order: [longitude, latitude]
      const [lng, lat] = row.location?.coordinates ?? [];
      const to = toGeoPoint(lat, lng);
      return { row, distance: to ? distanceKm(from, to) : undefined };
    })
    .sort((a, b) => {
      const byDistance = (a.distance ?? Infinity) - (b.distance ?? Infinity);
      if (byDistance) return byDistance; // NaN (both Infinity) -> by name
      return byName(a.row, b.row);
    });

/** One page of [filter]'s merchants, in the order [arrange] gives. */
const findInOrder = async (
  filter: Record<string, unknown>,
  arrange: (rows: Row[]) => { row: Row; distance?: number }[],
  page: number,
  limit: number,
  fields?: string
): Promise<{ rows: any[]; total: number }> => {
  // Small rows first (id, name, location) to sort, then only this page in full
  const all = (await User.find(filter)
    .select("businessName location")
    .lean()) as unknown as Row[];
  const wanted = arrange(all).slice((page - 1) * limit, page * limit);

  const query = User.find({ _id: { $in: wanted.map((w) => w.row._id) } });
  if (fields) query.select(fields);
  const docs = await query.lean();
  const byId = new Map(docs.map((d: any) => [String(d._id), d]));

  const rows = wanted
    .filter((w) => byId.has(String(w.row._id)))
    .map((w) => ({
      ...byId.get(String(w.row._id)),
      distance:
        w.distance === undefined ? undefined : Number(w.distance.toFixed(2)),
    }));
  return { rows, total: all.length };
};

/** One page of merchants matching [filter], nearest first. */
export const findNearestMerchants = (
  filter: Record<string, unknown>,
  from: GeoPoint,
  page: number,
  limit: number,
  fields?: string
) => findInOrder(filter, (rows) => sortByDistance(rows, from), page, limit, fields);

/* ================= TOP RATED / MOST POPULAR (members) ================= */

/** [main, tie-break], bigger first. A merchant without a score comes last. */
export type Scores = Map<string, [number, number]>;

export const sortByScore = <T extends Row>(rows: T[], scores: Scores) =>
  [...rows]
    .sort((a, b) => {
      const x = scores.get(String(a._id));
      const y = scores.get(String(b._id));
      if (x && y) return y[0] - x[0] || y[1] - x[1] || byName(a, b);
      if (x || y) return x ? -1 : 1;
      return byName(a, b);
    })
    .map((row) => ({ row }));

// How many "average" ratings every shop starts with
const RATING_PRIOR = 10;

/**
 * Average pulled towards the average of all shops, so 200 ratings of 4.8 rank
 * above a single 5:
 * (10 x average of all shops + sum of this shop's ratings) / (10 + count)
 */
export const ratingScores = (
  stats: { _id: any; sum: number; count: number }[]
): Scores => {
  const count = stats.reduce((n, s) => n + s.count, 0);
  if (!count) return new Map();
  const average = stats.reduce((n, s) => n + s.sum, 0) / count;
  return new Map(
    stats.map((s) => [
      String(s._id),
      [(RATING_PRIOR * average + s.sum) / (RATING_PRIOR + s.count), s.count],
    ])
  );
};

// Every page of a list uses the same scores while they are cached (Redis)
const SCORES_TTL = 5 * 60; // seconds

const cachedScores = async (key: string, load: () => Promise<Scores>) => {
  const cached = await cacheGet<[string, [number, number]][]>(key);
  if (cached) return new Map(cached);
  const scores = await load();
  await cacheSet(key, [...scores], SCORES_TTL);
  return scores;
};

const loadScores = {
  top: () =>
    cachedScores("merchant-scores:top", async () =>
      ratingScores(
        await Rating.aggregate([
          {
            $group: {
              _id: "$merchantId",
              sum: { $sum: "$rating" },
              count: { $sum: 1 },
            },
          },
        ])
      )
    ),
  // Most customers, then most visits (completed transactions only)
  popular: () =>
    cachedScores("merchant-scores:popular", async () => {
      const stats = await Sell.aggregate([
        { $match: { status: "completed" } },
        {
          $group: {
            _id: { merchantId: "$merchantId", userId: "$userId" },
            visits: { $sum: 1 },
          },
        },
        {
          $group: {
            _id: "$_id.merchantId",
            customers: { $sum: 1 },
            visits: { $sum: "$visits" },
          },
        },
      ]);
      return new Map(stats.map((s) => [String(s._id), [s.customers, s.visits]]));
    }),
};

/** One page of merchants matching [filter], best rated / most popular first. */
export const findRankedMerchants = async (
  filter: Record<string, unknown>,
  by: "top" | "popular",
  page: number,
  limit: number
) => {
  const scores = await loadScores[by]();
  return findInOrder(filter, (rows) => sortByScore(rows, scores), page, limit);
};
