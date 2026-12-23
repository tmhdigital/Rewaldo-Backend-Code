import request from "supertest";
import app from "../app";
import { StatusCodes } from "http-status-codes";
import { COUNTRY_CITIES } from "../utils/city";

describe("GET /api/v1/location/cities", () => {
  it("returns the backend city list without login, cached for 1 hour", async () => {
    const res = await request(app).get("/api/v1/location/cities");
    expect(res.status).toBe(StatusCodes.OK);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual(COUNTRY_CITIES);
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
  });
});

describe("POST /api/v1/user (signup) city check", () => {
  const body = {
    fullName: "Test User",
    phone: "03001234567",
    email: "city-test@example.com",
    password: "Passw0rd!",
    role: "USER",
    country: "Pakistan",
  };

  it("returns 400 for a city not in the list", async () => {
    const res = await request(app)
      .post("/api/v1/user")
      .send({ ...body, city: "Punjab" });
    expect(res.status).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.message).toMatch(/valid city/i);
  });

  it("returns 400 for a country not in the list", async () => {
    const res = await request(app)
      .post("/api/v1/user")
      .send({ ...body, country: "India", city: "Lahore" });
    expect(res.status).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.message).toMatch(/valid country/i);
  });
});

describe("Customer export routes need login", () => {
  for (const url of [
    "/api/v1/report-analytics/customer/export",
    "/api/v1/report-analytics/customer/monthly/export",
    "/api/v1/report-analytics/accountings/cash-receivable/export",
  ]) {
    it(`${url} returns 401 without a token`, async () => {
      const res = await request(app).get(url);
      expect(res.status).toBe(StatusCodes.UNAUTHORIZED);
    });
  }
});
