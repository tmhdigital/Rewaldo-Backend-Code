import { maskLocation } from "../shared/maskLocation";

describe("maskLocation", () => {
  it("hides lat and lng anywhere in the query", () => {
    expect(maskLocation("/m?lat=33.68&lng=73.04&page=1")).toBe("/m?lat=***&lng=***&page=1");
    expect(maskLocation("/m?page=1&LAT=-33.6&lng=73.04")).toBe("/m?page=1&LAT=***&lng=***");
  });
  it("leaves other urls alone", () => {
    expect(maskLocation("/m?plat=1&page=2")).toBe("/m?plat=1&page=2");
  });
});
