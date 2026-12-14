import {
  COUNTRY_CITIES,
  applyCityToPayload,
  resolveCity,
} from "../utils/city";

describe("City list", () => {
  const cities = COUNTRY_CITIES.Pakistan;

  it("has 21 Pakistan cities, unique and sorted", () => {
    expect(cities).toHaveLength(21);
    expect(new Set(cities).size).toBe(21);
    expect([...cities]).toEqual([...cities].sort());
  });

  it("keeps the original 6 cities (old app versions send these)", () => {
    for (const c of ["Islamabad", "Karachi", "Lahore", "Peshawar", "Quetta", "Rawalpindi"]) {
      expect(cities).toContain(c);
    }
  });
});

describe("resolveCity", () => {
  it("returns the exact name for a listed city", () => {
    expect(resolveCity("Sialkot")).toBe("Sialkot");
    expect(resolveCity("Wah Cantt", "Pakistan")).toBe("Wah Cantt");
  });

  it("ignores case and extra spaces, returns the list spelling", () => {
    expect(resolveCity("  sialkot ")).toBe("Sialkot");
    expect(resolveCity("WAH   cantt")).toBe("Wah Cantt");
    expect(resolveCity("azad kashmir", "pakistan")).toBe("Azad Kashmir");
  });

  it("does not mix up similar names", () => {
    expect(resolveCity("Gujrat")).toBe("Gujrat");
    expect(resolveCity("Gujranwala")).toBe("Gujranwala");
    expect(resolveCity("Gujra")).toBeNull();
  });

  it("rejects cities not in the list", () => {
    expect(resolveCity("Punjab")).toBeNull();
    expect(resolveCity("Wah")).toBeNull();
    expect(resolveCity("Lahore Cantt")).toBeNull();
  });
});

describe("applyCityToPayload", () => {
  it("does nothing when city is not sent", () => {
    const p: Record<string, any> = { fcmToken: "x" };
    applyCityToPayload(p);
    expect(p).toEqual({ fcmToken: "x" });
  });

  it("leaves empty or null city as it is", () => {
    const a: Record<string, any> = { city: "" };
    const b: Record<string, any> = { city: null };
    applyCityToPayload(a);
    applyCityToPayload(b);
    expect(a.city).toBe("");
    expect(b.city).toBeNull();
  });

  it("saves the list spelling", () => {
    const p: Record<string, any> = { country: "Pakistan", city: "multan" };
    applyCityToPayload(p);
    expect(p.city).toBe("Multan");
  });

  it("throws 400 for a city not in the list", () => {
    expect(() => applyCityToPayload({ city: "Punjab" })).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
  });

  it("throws 400 for a non-string city", () => {
    expect(() => applyCityToPayload({ city: 123 })).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
  });
});
