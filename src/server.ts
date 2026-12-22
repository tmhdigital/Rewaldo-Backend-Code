import mongoose from "mongoose";
import app, { corsOptions } from "./app";
import config from "./config";
import { errorLogger, logger } from "./shared/logger";
import colors from "colors";
import { Server } from "socket.io";
import seedSuperAdmin from "./DB";
import { socketHelper } from "./helpers/socketHelper";
import { startCronJobs, stopCronJobs } from "./cronJobs";
import { userRoom } from "./helpers/socketEmitter";
import { validateEnv } from "./config/env.validation";
import { connectRedis, pubClient, subClient } from "./config/redisClients";
import { createAdapter } from "@socket.io/redis-adapter";
import {
  startNotificationQueue,
  stopNotificationQueue,
} from "./helpers/notificationQueue";
import { deliverNotificationChunk } from "./helpers/notificationsHelper";
let server: any;

// uncaught exception
process.on("uncaughtException", (error) => {
  errorLogger.error("uncaughtException Detected", error);
  process.exit(1);
});

async function main() {
  try {
    // 🔐 ENV validation FIRST
    validateEnv();

    // ─── CHANGE (file 01): tuned connection pool ───────────────────────
    // Sized for your DigitalOcean Managed MongoDB (1 CPU / 1 GB) and 2 PM2
    // cluster workers. Pool is PER WORKER, so total connections = maxPoolSize
    // × 2. With maxPoolSize 10 that's 20 total — safe for a 1GB DB. Do NOT
    // raise this much without upgrading the DB plan; too many connections
    // exhaust the small DB's memory. Timeouts make slow-DB requests fail fast
    // instead of hanging worker threads. Behaviour is otherwise unchanged.
    await mongoose.connect(config.database_url as string, {
      maxPoolSize: 10,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      maxIdleTimeMS: 60000,
    });
    logger.info(colors.green("🚀 Database connected successfully"));

    // ─── Drop stale indexes (one-time cleanup) ─────────────────────────
    try {
      const db = mongoose.connection.db;
      if (db) {
        await db.collection("digitalcardpromotions").dropIndex("cardCode_1");
        logger.info(colors.yellow("🧹 Dropped stale index: digitalcardpromotions.cardCode_1"));
      }
    } catch (indexErr: any) {
      if (indexErr?.codeName === "IndexNotFound" || indexErr?.code === 27) {
        // Index already gone — nothing to do
      } else {
        logger.error("Index cleanup warning:", indexErr?.message);
      }
    }
    // ───────────────────────────────────────────────────────────────────

    await seedSuperAdmin();

    // ─── CHANGE (file 10): connect Redis BEFORE accepting requests ─────
    // Sessions (Redis store) and the Socket.IO adapter both depend on Redis
    // being connected. Previously connectRedis() ran AFTER app.listen(),
    // leaving a tiny startup window where a request could hit the Redis
    // session store before Redis was ready. Connecting here closes that gap.
    // If Redis is down we DON'T crash — session store and auth cache both
    // fall back safely — we just log it loudly.
    if (process.env.REDIS_URL) {
      try {
        await connectRedis();
        logger.info(colors.green("Redis connected before server start"));
      } catch (err: any) {
        logger.error(`Redis connect failed at startup: ${err?.message}`);
      }
    }

    // start cron jobs (guarded to run on one worker only — see file 09)
    await startCronJobs();

    const port =
      typeof config.port === "number"
        ? config.port
        : Number(config.port);

    server = app.listen(port, "0.0.0.0", () => {
      logger.info(
        `Worker ${process.pid} listening on port:${config.port}`
      );
    });

    // socket setup
    const io = new Server(server, {
      pingTimeout: 60000,
      cors: corsOptions,
    });

    // ─── Socket.IO Redis adapter ───────────────────────────────────────
    // PM2 runs 2 workers. Without the Redis adapter an event emitted on one
    // worker never reaches a user connected to the other (about half of all
    // live events lost). Attach it now if Redis is ready, otherwise as soon
    // as it becomes ready, and say loudly that live events are unreliable
    // until then.
    let redisAdapterAttached = false;
    const attachRedisAdapter = () => {
      if (redisAdapterAttached) return;
      if (!(pubClient.isReady && subClient.isReady)) return;

      io.adapter(createAdapter(pubClient, subClient));
      redisAdapterAttached = true;

      // Sockets that connected before the adapter was swapped lose their
      // rooms: join them again.
      for (const s of io.of("/").sockets.values()) {
        const userId = s.data?.userId;
        if (userId) s.join(userRoom(userId));
        if (s.data?.merchantRoom) s.join(s.data.merchantRoom);
      }
      logger.info("Socket.IO Redis adapter attached");
    };

    if (process.env.REDIS_URL) {
      attachRedisAdapter();
      if (!redisAdapterAttached) {
        logger.error(
          "Socket.IO Redis adapter NOT attached (Redis not ready). With more " +
            "than one PM2 worker, live events will be lost until Redis is ready."
        );
        pubClient.on("ready", attachRedisAdapter);
        subClient.on("ready", attachRedisAdapter);
      }
    } else if (process.env.NODE_APP_INSTANCE !== undefined) {
      logger.error(
        "REDIS_URL is not set but the app runs under PM2: live socket events " +
          "will not reach users connected to another worker."
      );
    }

    socketHelper.socket(io);

    global.io = io;

    // Background notification delivery (BullMQ). Started after Socket.IO,
    // because the worker sends the live events. Without Redis, notifications
    // are delivered inline as before.
    startNotificationQueue((job) => deliverNotificationChunk(job));

    // 🔥 GRACEFUL SHUTDOWN (SIGTERM)
    process.on("SIGTERM", async () => {
      logger.info("SIGTERM received");

      try {
        stopCronJobs();

        // Let running notification jobs finish; unfinished ones stay in
        // Redis and resume on the next start.
        await stopNotificationQueue();

        io.close(() => {
          logger.info("Socket server closed");
        });

        if (server) {
          server.close(() => {
            logger.info("HTTP server closed");
          });
        }
      } catch (error) {
        errorLogger.error("Error during graceful shutdown", error);
      }
    });

    // handle unhandledRejection
    process.on("unhandledRejection", (error) => {
      errorLogger.error("UnhandledRejection Detected", error);
      process.exit(1);
    });
  } catch (error) {
    errorLogger.error(
      colors.red("🤢 Failed to connect Database"),
      error
    );
    process.exit(1);
  }
}

main();