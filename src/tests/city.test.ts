import {
  COUNTRY_CITIES,
  applyCityToPayload,
  compareCityNames,
  isAllowedCityValue,
  resolveCity,
  resolveCountry,
} from "../utils/city";

describe("City list", () => {
  const cities = COUNTRY_CITIES.Pakistan;

  // Ginti hardcode nahi: nayi city add karne par test na toote.
  it("has unique Pakistan cities in alphabetical order", () => {
    expect(cities.length).toBeGreaterThan(0);
    expect(new Set(cities).size).toBe(cities.length);
    expect([...cities]).toEqual([...cities].sort(compareCityNames));
  });

  it("every country's list is A→Z (sorted by the server, not by hand)", () => {
    for (const list of Object.values(COUNTRY_CITIES)) {
      expect([...list]).toEqual([...list].sort(compareCityNames));
    }
  });

  it("sorts A→Z ignoring upper/lower case", () => {
    expect(
      ["wah Cantt", "Abbottabad", "karachi", "Islamabad"].sort(compareCityNames)
    ).toEqual(["Abbottabad", "Islamabad", "karachi", "wah Cantt"]);
  });

  it("cannot be changed at run time", () => {
    expect(Object.isFrozen(COUNTRY_CITIES)).toBe(true);
    expect(Object.isFrozen(cities)).toBe(true);
    expect(() => (cities as string[]).push("Fake City")).toThrow();
    expect(() => {
      (COUNTRY_CITIES as Record<string, readonly string[]>).India = ["Delhi"];
    }).toThrow();
    expect(cities).not.toContain("Fake City");
  });
});

describe("resolveCountry", () => {
  it("returns the list spelling", () => {
    expect(resolveCountry("Pakistan")).toBe("Pakistan");
    expect(resolveCountry("  pakistan ")).toBe("Pakistan");
  });

  it("rejects unknown or empty countries", () => {
    expect(resolveCountry("India")).toBeNull();
    expect(resolveCountry("")).toBeNull();
    expect(resolveCountry("🇵🇰    Pakistan")).toBeNull();
    expect(resolveCountry(123)).toBeNull();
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
  it("does nothing when city and country are not sent", () => {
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

  it("saves a spaces-only city as empty, not as spaces", () => {
    const p: Record<string, any> = { city: "   " };
    applyCityToPayload(p);
    expect(p.city).toBe("");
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

  it("throws 400 for a country not in the list", () => {
    expect(() => applyCityToPayload({ country: "India", city: "Lahore" })).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
    expect(() => applyCityToPayload({ country: "India" })).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
    expect(() => applyCityToPayload({ country: { $ne: "" } })).toThrow(
      expect.objectContaining({ statusCode: 400 })
    );
  });

  it("saves the list spelling of the country", () => {
    const p: Record<string, any> = { country: "  pakistan ", city: "Lahore" };
    applyCityToPayload(p);
    expect(p.country).toBe("Pakistan");
    expect(p.city).toBe("Lahore");
  });

  it("leaves empty country empty", () => {
    const p: Record<string, any> = { country: "  ", city: "Lahore" };
    applyCityToPayload(p);
    expect(p.country).toBe("");
    expect(p.city).toBe("Lahore");
  });
});

describe("isAllowedCityValue (User model validator)", () => {
  it("allows listed, empty and missing cities", () => {
    expect(isAllowedCityValue("Lahore")).toBe(true);
    expect(isAllowedCityValue("  lahore ")).toBe(true);
    expect(isAllowedCityValue("")).toBe(true);
    expect(isAllowedCityValue("   ")).toBe(true);
    expect(isAllowedCityValue(undefined)).toBe(true);
    expect(isAllowedCityValue(null)).toBe(true);
  });

  it("blocks cities not in the list and non-strings", () => {
    expect(isAllowedCityValue("Punjab")).toBe(false);
    expect(isAllowedCityValue(123)).toBe(false);
  });
});
