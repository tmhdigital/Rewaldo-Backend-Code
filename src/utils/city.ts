import { StatusCodes } from "http-status-codes";
import ApiError from "../errors/ApiErrors";

/**
 * Country -> City list. Yehi ek asal list hai.
 *
 * Customer app, Merchant app, Business dashboard aur Admin dashboard yeh list
 * `GET /location/cities` se lete hain. Nayi city add karni ho to sirf yahan
 * add karein aur backend deploy karein: app release ki zaroorat nahi.
 *
 * Apps ke andar ek fallback copy bhi hai (internet na ho ya API fail ho).
 * Wo copy agle app release par is list se mila dein.
 */
/** A→Z, chhote/bare huroof ka farq nahi (har jagah yehi order dikhta hai). */
export const compareCityNames = (a: string, b: string) =>
  a.localeCompare(b, "en", { sensitivity: "base" });

/**
 * Sorted, frozen copy. Nayi city list mein kahin bhi likh dein: API aur
 * validation hamesha A→Z list dete hain.
 * Object.freeze: TypeScript ka Readonly sirf compile time par hai; freeze ke
 * baghair run time par `push` se list badli ja sakti thi.
 */
const sortedCities = (names: readonly string[]): readonly string[] =>
  Object.freeze([...names].sort(compareCityNames));

const PAKISTAN_CITIES = sortedCities([
  "Abbottabad",
  "Azad Kashmir",
  "Faisalabad",
  "Gujranwala",
  "Gujrat",
  "Hyderabad",
  "Islamabad",
  "Jhelum",
  "Karachi",
  "Lahore",
  "Mingora",
  "Multan",
  "Murree",
  "Nowshera",
  "Peshawar",
  "Quetta",
  "Rawalpindi",
  "Sargodha",
  "Sialkot",
  "Taxila",
  "Wah Cantt",
]);

export const COUNTRY_CITIES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    Pakistan: PAKISTAN_CITIES,
  });

export const CITY_MESSAGES = Object.freeze({
  invalid: "Please select a valid city from the list.",
  invalidCountry: "Please select a valid country from the list.",
});

const normalize = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLowerCase();

/** Country list mein ho to sahi spelling, warna null. */
export const resolveCountry = (country: unknown): string | null => {
  if (typeof country !== "string") return null;
  const wanted = normalize(country);
  if (!wanted) return null;
  return (
    Object.keys(COUNTRY_CITIES).find((k) => normalize(k) === wanted) ??
    null
  );
};

const findIn = (list: readonly string[], value: string) => {
  const wanted = normalize(value);
  return list.find((c) => normalize(c) === wanted);
};

/**
 * City list mein ho to sahi spelling wala naam deta hai, warna null.
 * Country list mein ho to sirf us country ki cities dekhi jati hain.
 */
export const resolveCity = (city: string, country?: unknown): string | null => {
  const countryKey = resolveCountry(country);

  const lists = countryKey
    ? [COUNTRY_CITIES[countryKey]]
    : Object.values(COUNTRY_CITIES);

  for (const list of lists) {
    const match = findIn(list, city);
    if (match) return match;
  }
  return null;
};

/**
 * Payload mein `country` / `city` aayi ho to check karo aur sahi spelling set karo.
 * - country: bheji ho (khaali na ho) to list mein honi chahiye, warna 400.
 * - city bheji hi nahi (undefined) → kuch nahi (FCM, location jaise updates).
 * - khaali city ("" / null / sirf spaces) → "" ya null save hota hai.
 * - list se bahar → 400.
 * Purane users ka data nahi chheda jata; check sirf naye save par hai.
 */
export const applyCityToPayload = (payload: Record<string, any>): void => {
  if (!payload) return;

  applyCountryToPayload(payload);

  if (payload.city === undefined || payload.city === null) return;

  if (typeof payload.city !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalid);
  }

  // Sirf spaces: khaali maan kar "" save karo, spaces nahi
  if (payload.city.trim() === "") {
    payload.city = "";
    return;
  }

  const resolved = resolveCity(payload.city, payload.country);
  if (!resolved) {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalid);
  }
  payload.city = resolved;
};

const applyCountryToPayload = (payload: Record<string, any>): void => {
  if (payload.country === undefined || payload.country === null) return;

  if (typeof payload.country !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalidCountry);
  }

  if (payload.country.trim() === "") {
    payload.country = "";
    return;
  }

  const resolved = resolveCountry(payload.country);
  if (!resolved) {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalidCountry);
  }
  payload.country = resolved;
};

/**
 * Mongoose validator (User model): koi naya rasta `applyCityToPayload` call
 * karna bhool jaye to bhi list se bahar city save na ho.
 * Purani save hui value (e.g. "Punjab") ko nahi rokta jab tak city badli na
 * jaye, warna un users ki har save (login, FCM token) fail ho jati.
 */
export const isAllowedCityValue = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value !== "string") return false;
  if (value.trim() === "") return true;
  return resolveCity(value) !== null;
};
