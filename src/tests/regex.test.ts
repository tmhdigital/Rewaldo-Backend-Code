import { containsMatch, escapeRegex, exactMatch } from "../utils/regex";

const test = (filter: { $regex: string; $options: string }, value: string) =>
  new RegExp(filter.$regex, filter.$options).test(value);

describe("escapeRegex", () => {
  it("turns special characters into plain text", () => {
    expect(escapeRegex("(")).toBe("\\(");
    expect(escapeRegex(".*")).toBe("\\.\\*");
    expect(() => new RegExp(escapeRegex("(a+)+$["))).not.toThrow();
  });

  it("handles non-string input without crashing", () => {
    expect(escapeRegex(undefined)).toBe("");
    expect(escapeRegex(null)).toBe("");
    expect(escapeRegex(42)).toBe("42");
  });
});

describe("exactMatch (city filters)", () => {
  it("matches the whole name, any case, trimmed", () => {
    expect(test(exactMatch(" lahore "), "Lahore")).toBe(true);
    expect(test(exactMatch("Wah Cantt"), "wah cantt")).toBe(true);
  });

  it("does not match part of a name", () => {
    expect(test(exactMatch("Lahore"), "Lahore Cantt")).toBe(false);
    expect(test(exactMatch("Gujrat"), "Gujranwala")).toBe(false);
  });

  it("does not let regex input match everything or crash", () => {
    expect(test(exactMatch(".*"), "Lahore")).toBe(false);
    expect(() => exactMatch("(")).not.toThrow();
    expect(test(exactMatch("("), "(")).toBe(true);
  });
});

describe("containsMatch (search boxes)", () => {
  it("matches any part, any case", () => {
    expect(test(containsMatch("ali"), "Muhammad Ali")).toBe(true);
  });

  it("treats regex characters as text", () => {
    expect(test(containsMatch(".*"), "Lahore")).toBe(false);
    expect(test(containsMatch("a.b"), "axb")).toBe(false);
    expect(test(containsMatch("a.b"), "a.b shop")).toBe(true);
  });
});
