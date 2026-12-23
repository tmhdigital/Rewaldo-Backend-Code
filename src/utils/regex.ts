/**
 * User input se Mongo `$regex` filter banane ke helpers.
 *
 * Raw input seedha regex mein na dalein: "(" se 500 aata hai, ".*" sab match
 * karta hai, aur bhaari pattern DB CPU kha sakta hai. Yeh helpers input ko
 * escape karte hain, yani wo sirf saada text ki tarah match hota hai.
 */

/** Regex ke special characters ko escape karta hai. */
export const escapeRegex = (value: unknown): string =>
  String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Poora naam, case ignore (e.g. city "lahore" → sirf "Lahore"). */
export const exactMatch = (value: unknown) => ({
  $regex: `^${escapeRegex(String(value ?? "").trim())}$`,
  $options: "i",
});

/** Naam ka koi bhi hissa, case ignore (search box ke liye). */
export const containsMatch = (value: unknown) => ({
  $regex: escapeRegex(String(value ?? "").trim()),
  $options: "i",
});
