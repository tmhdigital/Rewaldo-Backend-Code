import {
  distanceKm,
  sortByDistance,
  toGeoPoint,
} from "../shared/merchantOrder";

jest.mock("../app/modules/user/user.model", () => ({ User: {} }));

const islamabad = { lat: 33.6844, lng: 73.0479 };
const m = (id: string, businessName: string, coordinates?: number[]) => ({
  _id: id,
  businessName,
  location: coordinates ? { coordinates } : undefined,
});

describe("toGeoPoint", () => {
  it("reads query strings", () => {
    expect(toGeoPoint("33.6", "73.04")).toEqual({ lat: 33.6, lng: 73.04 });
  });

  it("ignores missing, wrong and 0,0 values (list falls back to A–Z)", () => {
    expect(toGeoPoint(undefined, "73")).toBeUndefined();
    expect(toGeoPoint("", "")).toBeUndefined();
    expect(toGeoPoint("abc", "73")).toBeUndefined();
    expect(toGeoPoint("999", "73")).toBeUndefined();
    expect(toGeoPoint(["33"], "73")).toBeUndefined();
    expect(toGeoPoint("0", "0")).toBeUndefined();
  });
});

describe("sortByDistance", () => {
  it("measures the distance in km", () => {
    // Islamabad -> Lahore is about 270 km in a straight line
    const km = distanceKm(islamabad, { lat: 31.5204, lng: 74.3587 });
    expect(km).toBeGreaterThan(260);
    expect(km).toBeLessThan(280);
  });

  it("puts nearest first, keeps far ones, and no location last (A–Z)", () => {
    const sorted = sortByDistance(
      [
        m("1", "zeta"),
        m("2", "Lahore Shop", [74.3587, 31.5204]),
        m("3", "Alpha", [0, 0]),
        m("4", "Near Shop", [73.05, 33.69]),
        m("5", "Karachi Shop", [67.0011, 24.8607]),
      ],
      islamabad
    );
    expect(sorted.map((s) => s.row._id)).toEqual(["4", "2", "5", "3", "1"]);
    expect(sorted[4].distance).toBeUndefined();
  });

  it("gives the same order every time when distances are equal", () => {
    const rows = [m("b", "Same", [73, 33]), m("a", "Same", [73, 33])];
    const ids = (r: typeof rows) => sortByDistance(r, islamabad).map((s) => s.row._id);
    expect(ids(rows)).toEqual(["a", "b"]);
    expect(ids([...rows].reverse())).toEqual(["a", "b"]);
  });
});
