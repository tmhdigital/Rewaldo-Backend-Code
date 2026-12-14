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
export const COUNTRY_CITIES: Readonly<Record<string, readonly string[]>> = {
  Pakistan: [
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
  ],
};

export const CITY_MESSAGES = {
  invalid: "Please select a valid city from the list.",
};

const normalize = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLowerCase();

const findIn = (list: readonly string[], value: string) => {
  const wanted = normalize(value);
  return list.find((c) => normalize(c) === wanted);
};

/**
 * City list mein ho to sahi spelling wala naam deta hai, warna null.
 * Country list mein ho to sirf us country ki cities dekhi jati hain.
 */
export const resolveCity = (city: string, country?: unknown): string | null => {
  const countryKey =
    typeof country === "string"
      ? Object.keys(COUNTRY_CITIES).find(
          (k) => normalize(k) === normalize(country)
        )
      : undefined;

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
 * Payload mein `city` aayi ho to check karo aur sahi spelling set karo.
 * - city bheji hi nahi (undefined) → kuch nahi (FCM, location jaise updates).
 * - khaali city ("" / null) → waisi hi rehti hai (pehle jaisa behaviour).
 * - list se bahar → 400.
 * Purane users ka data nahi chheda jata; check sirf naye save par hai.
 */
export const applyCityToPayload = (payload: Record<string, any>): void => {
  if (!payload || payload.city === undefined || payload.city === null) return;

  if (typeof payload.city !== "string") {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalid);
  }

  if (payload.city.trim() === "") return;

  const resolved = resolveCity(payload.city, payload.country);
  if (!resolved) {
    throw new ApiError(StatusCodes.BAD_REQUEST, CITY_MESSAGES.invalid);
  }
  payload.city = resolved;
};
