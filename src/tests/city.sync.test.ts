import fs from "fs";
import path from "path";
import { COUNTRY_CITIES } from "../utils/city";

/**
 * Backend ki city list (utils/city.ts) asal list hai. Dashboards aur apps mein
 * fallback copies hain (API fail ho to). Yeh test har copy ko backend list se
 * milata hai, taake koi copy peeche na reh jaye.
 *
 * Copies doosri repos mein hain. Jo repo backend ke saath wale folder mein na
 * ho (e.g. CI par sirf backend), us copy ka test skip hota hai.
 */
const WORKSPACE = path.resolve(__dirname, "../../..");

const COPIES: { name: string; file: string }[] = [
  {
    name: "Admin dashboard",
    file: "Loyalty-Frontend-Code/admin-dashboard-frontend/src/data/cities.js",
  },
  {
    name: "Business dashboard",
    file: "Loyalty-Frontend-Code/business-dashboard-frontend/src/data/cities.js",
  },
  {
    name: "Customer app",
    file: "Mobile-Customer-Code/mlitech_loyalty_and_rewards_app/lib/service/city/city_service.dart",
  },
  {
    name: "Merchant app",
    file: "Mobile-Merchant-Code/mlitech-merchant/merchent/lib/constant/location_options.dart",
  },
];

/** File mein pehli `Pakistan: [ ... ]` array ke naam nikalta hai (JS ya Dart). */
const readPakistanCities = (source: string): string[] => {
  const block = source.match(/["']?Pakistan["']?\s*:\s*\[([\s\S]*?)\]/);
  if (!block) throw new Error("Pakistan city list not found");
  return [...block[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
};

describe("Fallback city lists match the backend list", () => {
  const backend = [...COUNTRY_CITIES.Pakistan];

  it("backend has only Pakistan (update this test when a country is added)", () => {
    expect(Object.keys(COUNTRY_CITIES)).toEqual(["Pakistan"]);
  });

  for (const copy of COPIES) {
    const full = path.join(WORKSPACE, copy.file);
    const run = fs.existsSync(full) ? it : it.skip;

    run(`${copy.name} (${copy.file})`, () => {
      const cities = readPakistanCities(fs.readFileSync(full, "utf8"));
      expect(cities).toEqual(backend);
    });
  }
});
