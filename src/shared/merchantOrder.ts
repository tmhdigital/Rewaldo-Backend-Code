// Order of the customer Merchants list (guests and members):
//   phone location sent -> every merchant, nearest first, with distance (km)
//   no location         -> every merchant, A–Z
// No radius: merchants without a saved location come last, A–Z.
// Distances are calculated here (straight line). No Google API.
import { User } from "../app/modules/user/user.model";

export type GeoPoint = { lat: number; lng: number };

export const A_TO_Z_SORT = "businessName _id";
export const A_TO_Z_COLLATION = { locale: "en", strength: 2 };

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
      return (
        (a.row.businessName ?? "").localeCompare(b.row.businessName ?? "", "en", {
          sensitivity: "base",
        }) || String(a.row._id).localeCompare(String(b.row._id))
      );
    });

/** One page of merchants matching [filter], nearest first. */
export const findNearestMerchants = async (
  filter: Record<string, unknown>,
  from: GeoPoint,
  page: number,
  limit: number,
  fields?: string
): Promise<{ rows: any[]; total: number }> => {
  // Small rows first (id, name, location) to sort, then only this page in full
  const all = (await User.find(filter)
    .select("businessName location")
    .lean()) as unknown as Row[];
  const wanted = sortByDistance(all, from).slice((page - 1) * limit, page * limit);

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
