import express from "express";
import rateLimit from "express-rate-limit";
import request from "supertest";

jest.mock("../config/redisClients", () => ({ pubClient: { isReady: false } }));
jest.mock("../shared/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

import {
  clientIp,
  clientIpKey,
  isCloudflareIp,
  isPrivateIp,
  lazyLimiter,
} from "../app/middlewares/rateLimiter";

// Same proxy setup as app.ts
const makeApp = () => {
  const app = express();
  app.set("trust proxy", 1);
  app.get("/ip", (req, res) => {
    res.json({ ip: clientIp(req) });
  });
  return app;
};

const ipFor = async (xff?: string) => {
  const r = request(makeApp()).get("/ip");
  if (xff) r.set("X-Forwarded-For", xff);
  return (await r).body.ip as string;
};

describe("isCloudflareIp", () => {
  it("knows Cloudflare v4 and v6 ranges", () => {
    expect(isCloudflareIp("172.70.1.2")).toBe(true);
    expect(isCloudflareIp("104.23.255.1")).toBe(true);
    expect(isCloudflareIp("2606:4700::1111")).toBe(true);
    expect(isCloudflareIp("39.40.1.2")).toBe(false);
    expect(isCloudflareIp("not-an-ip")).toBe(false);
  });
  it("private ranges", () => {
    expect(isPrivateIp("10.1.2.3")).toBe(true);
    expect(isPrivateIp("fe80::1")).toBe(true);
    expect(isPrivateIp("39.40.1.2")).toBe(false);
  });
});

describe("clientIp", () => {
  it("Cloudflare -> Render: skips the Cloudflare edge", async () => {
    expect(await ipFor("39.40.1.2, 172.70.1.2")).toBe("39.40.1.2");
  });
  it("same user through different Cloudflare edges gets one IP", async () => {
    const a = await ipFor("39.40.1.2, 172.70.1.2");
    const b = await ipFor("39.40.1.2, 162.158.9.9");
    expect(a).toBe(b);
  });
  it("Cloudflare + private Render hop", async () => {
    expect(await ipFor("39.40.1.2, 172.70.1.2, 10.0.0.5")).toBe("39.40.1.2");
  });
  it("Nginx (one hop)", async () => {
    expect(await ipFor("39.40.1.2")).toBe("39.40.1.2");
  });
  it("cannot be faked by a client-sent X-Forwarded-For", async () => {
    // client sent "1.1.1.1"; Cloudflare appended the real IP, then its edge
    expect(await ipFor("1.1.1.1, 39.40.1.2, 172.70.1.2")).toBe("39.40.1.2");
    // bypassing Cloudflare with a fake Cloudflare entry: own IP is used
    expect(await ipFor("1.1.1.1, 172.70.1.2, 39.40.9.9")).toBe("39.40.9.9");
  });
  it("garbage entries stop the walk", async () => {
    expect(await ipFor("junk, 39.40.1.2")).toBe("39.40.1.2");
  });
  it("no X-Forwarded-For: socket address (private, IP limits skip it)", async () => {
    expect(isPrivateIp(await ipFor())).toBe(true);
  });
});

describe("limiter keyed by clientIpKey", () => {
  it("blocks one user even when Cloudflare edges rotate", async () => {
    const app = express();
    app.set("trust proxy", 1);
    app.use(
      lazyLimiter(() =>
        rateLimit({
          windowMs: 60_000,
          max: 3,
          keyGenerator: clientIpKey,
          validate: { creationStack: false },
        })
      )
    );
    app.get("/", (_req, res) => {
      res.send("ok");
    });
    const edges = ["172.70.1.2", "162.158.9.9", "104.23.1.1", "172.71.5.5"];
    const codes: number[] = [];
    for (const edge of edges) {
      const r = await request(app)
        .get("/")
        .set("X-Forwarded-For", `39.40.1.2, ${edge}`);
      codes.push(r.status);
    }
    expect(codes).toEqual([200, 200, 200, 429]);
    // another user is not affected
    const other = await request(app)
      .get("/")
      .set("X-Forwarded-For", "39.40.7.7, 172.70.1.2");
    expect(other.status).toBe(200);
  });
});
