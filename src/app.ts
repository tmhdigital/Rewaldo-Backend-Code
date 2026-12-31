import express, { NextFunction, Request, Response } from "express";
import path from "path";
import cors from "cors";
import { StatusCodes } from "http-status-codes";
import { Morgan } from "./shared/morgan";

import globalErrorHandler from "./app/middlewares/globalErrorHandler";
import requestContext from "./app/middlewares/requestContext";
import session from "express-session";
import { RedisStore } from "connect-redis";
import helmet from "helmet";
import mongoSanitize from "express-mongo-sanitize";
import xss from "xss-clean";
import { pubClient } from "./config/redisClients";
import cookieParser from "cookie-parser";

// Subscription Routes import
import handleStripeWebhook from "./helpers/handleStripeWebhook";
import { logger } from "./shared/logger";
import { maskLocation } from "./shared/maskLocation";
import router from "./app/routes";
import config from "./config";

const app = express();
// Proves to VeriQ that this address is ours; can go once the domain is verified
app.get("/.well-known/qa-verification.txt", (_req, res) => res.type("text/plain").send("Tj6RR03DXYGgdHjcjSGA7qEC"));

// The API runs behind one Nginx proxy: trust exactly that hop, so req.ip is
// the real client IP (rate limits, audit logs) and cannot be faked by a
// client-sent X-Forwarded-For.
app.set("trust proxy", 1);

let sessionStore: session.Store | undefined = undefined;

if (process.env.REDIS_URL) {
  try {
    sessionStore = new RedisStore({
      client: pubClient,
      prefix: "sess:",
      ttl: 60 * 60 * 24, // 1 day — matches cookie maxAge below
    });
    logger.info("🗝️  Session store: Redis");
  } catch (err: any) {
    logger.error(
      `connect-redis unavailable, using in-memory session store: ${err?.message}`
    );
    sessionStore = undefined;
  }
} else {
  logger.warn("REDIS_URL not set — using in-memory session store (dev only)");
}

/* ==========================================================
   CORS CONFIGURATION
========================================================== */

const allowedOrigins = [
  // Production
  config.client_url,
  config.admin_url,

  // Local development (sirf production ke ilawa)
  ...(config.node_env !== "production" ? [
    "http://localhost:3000",
    "http://localhost:3003",
    "http://localhost:3004",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://10.10.26.175:3003",
    "http://10.10.26.175:3004",
    "http://31.97.117.41:3003",
    "http://31.97.117.41:3004",
    "http://172.17.80.1:3000",
    "http://192.168.32.1:3000",
  ] : []),
].filter(Boolean);

export const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow mobile apps, Postman, server-to-server requests
    if (!origin) {
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    // Allow all Vercel preview deployments
    if (
      origin.endsWith(".vercel.app") &&
      (origin.includes("rewaldo-admin") ||
        origin.includes("rewaldo-business"))
    ) {
      return callback(null, true);
    }

    logger.warn(`CORS blocked: ${origin}`);

    callback(new Error(`Origin ${origin} not allowed by CORS`));
  },

  credentials: true,

  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],

  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Accept",
    "Origin",
  ],
};

/* ==========================================================
   STRIPE WEBHOOK (MUST COME BEFORE JSON PARSER)
========================================================== */

app.post(
  "/api/v1/subscription/webhook",
  express.raw({ type: "application/json" }),
  handleStripeWebhook
);

/* ==========================================================
   MIDDLEWARES
========================================================== */

// Morgan
app.use(Morgan.successHandler);
app.use(Morgan.errorHandler);

// Cookie parser
app.use(cookieParser());

// CORS
app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// Security
app.use(
  helmet({
    crossOriginResourcePolicy: {
      policy: "cross-origin",
    },
  })
);

app.use(mongoSanitize());
app.use(xss());

// Body parsers
app.use(express.json({ limit: "10mb" }));
app.use(
  express.urlencoded({
    limit: "10mb",
    extended: true,
  })
);

// The mongoSanitize() above runs before the body parsers, so it only cleans
// query, params and headers (req.body is still empty then). This cleans the
// parsed body too: keys starting with "$" (Mongo operators) are removed.
// Dotted keys are kept, as some bodies use them for nested fields.
// (xss() is deliberately NOT applied to bodies: it HTML-escapes every string,
// which would change passwords that contain < > & " ' and break login.)
app.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    mongoSanitize.sanitize(req.body, { allowDots: true });
  }
  next();
});

// Static files
//
// NOTE: pehle ye `express.static("uploads")` tha, jo `uploads` folder ko root `/`
// par serve karta tha. Us se DB mein save shuda path `/uploads/images/x.jpg`
// disk par `uploads/uploads/images/x.jpg` dhoondta tha, jo kabhi mila hi nahi.
//
// Naye uploads ab DigitalOcean Spaces par jaate hain aur DB mein poora CDN URL
// save hota hai. Ye mount sirf purane (legacy) local files ke liye rakha gaya hai
// taake migration ke doran purani images bhi khulti rahein.
//
// Do mounts jaan bujh kar rakhe gaye hain, kyunke DB mein teen daur ke
// paths pare hain:
//
//   1) "/images/x.jpg"          -> purane diskStorage daur ke records
//   2) "/uploads/images/x.jpg"  -> local development mode ke naye records
//   3) "https://cdn.../..."     -> Spaces mode ke records (yahan se nahi aate)
//
// Pehla mount case 1 ko serve karta hai, doosra case 2 ko.
app.use(express.static(path.join(process.cwd(), "uploads")));
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

/* ==========================================================
   SESSION
========================================================== */

app.use(
  session({
    store: sessionStore, // undefined => express-session uses default MemoryStore

    secret: process.env.SESSION_SECRET as string,

    resave: false,
    saveUninitialized: false,

    cookie: {
      secure: process.env.NODE_ENV === "production",

      httpOnly: true,

      // Required when frontend and backend are on different domains
      sameSite:
        process.env.NODE_ENV === "production"
          ? "none"
          : "lax",

      maxAge: 1000 * 60 * 60 * 24, // 1 day
    },
  })
);

/* ==========================================================
   REQUEST LOGGER
========================================================== */

// Har request ka requestId (audit logs ke liye)
app.use(requestContext);

app.use((req: Request, res: Response, next) => {
  const start = Date.now();
  res.on("finish", () => {
    logger.info("HTTP Request", {
      worker: process.pid,
      method: req.method,
      // Exact phone location is never written to the logs
      url: maskLocation(req.originalUrl),
      status: res.statusCode,
      durationMs: Date.now() - start,
    });
  });
  next();
});

/* ==========================================================
   HEALTH CHECK
========================================================== */

app.get("/health", (req: Request, res: Response) => {
  res.status(StatusCodes.OK).json({
    success: true,
    message: "Server is healthy",
    uptime: process.uptime(),
  });
});

/* ==========================================================
   ROUTES
========================================================== */

app.use("/api/v1", router);

app.get("/", (req: Request, res: Response) => {
  res.send("Hey Backend, How can I assist you");
});

/* ==========================================================
   ERROR HANDLERS
========================================================== */

app.use(globalErrorHandler);

app.use((req: Request, res: Response) => {
  res.status(StatusCodes.NOT_FOUND).json({
    success: false,
    message: "Not Found",
    errorMessages: [
      {
        path: req.originalUrl,
        message: "API DOESN'T EXIST",
      },
    ],
  });
});

export default app;
// Comment added to check the CI working properly or not.