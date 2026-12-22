// src/helpers/notificationQueue.ts
//
// Background delivery of notifications (BullMQ on the Redis we already run).
//
// sendNotification() saves the notification once, then adds one job per
// 1,000 recipients. A worker (running inside every API process) writes the
// inbox rows, sends the socket event and the push for that chunk. So:
//   - the HTTP request returns at once, even for a broadcast to many users;
//   - a chunk whose inbox write fails is retried with backoff;
//   - jobs are stored in Redis, so a restart or deploy resumes them;
//   - each chunk has a fixed job id, so it can never be queued twice.
//
// When REDIS_URL is not set, or Redis is down, nothing is queued and
// sendNotification() delivers inline, exactly as before.

import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import config from "../config";
import { logger } from "../shared/logger";

export const NOTIFICATION_QUEUE_NAME = "notification-delivery";

/** One chunk of one notification (at most 1,000 recipients). */
export interface DeliveryJob {
  notificationId: string;
  userIds: string[];
  title: string;
  body: string;
  type: string;
  metadata?: Record<string, unknown>;
  attachments: string[];
  /** ISO date of the notification (inbox rows use the same time). */
  createdAt: string;
  sendSocket: boolean;
  sendPush: boolean;
}

export type DeliveryProcessor = (job: DeliveryJob) => Promise<unknown>;

let queue: Queue<DeliveryJob> | null = null;
let worker: Worker<DeliveryJob> | null = null;
let queueConnection: Redis | null = null;
let workerConnection: Redis | null = null;

// An "error" event with no listener would crash the process.
const logRedisErrors = (client: Redis, name: string) => {
  client.on("error", (err) =>
    logger.error(`Notification queue Redis [${name}] error: ${err?.message}`)
  );
};

/**
 * Starts the queue and its worker. Call once, after Socket.IO is ready
 * (the worker sends socket events). Does nothing without REDIS_URL.
 */
export const startNotificationQueue = (processor: DeliveryProcessor) => {
  if (!config.redis_url || queue) return;

  try {
    // Queue side: fail fast when Redis is down, so the caller can deliver
    // inline instead of waiting.
    queueConnection = new Redis(config.redis_url, {
      maxRetriesPerRequest: null,
      enableOfflineQueue: false,
    });
    // Worker side: waits for Redis and resumes on its own.
    workerConnection = new Redis(config.redis_url, {
      maxRetriesPerRequest: null,
    });
    logRedisErrors(queueConnection, "queue");
    logRedisErrors(workerConnection, "worker");

    queue = new Queue<DeliveryJob>(NOTIFICATION_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { age: 24 * 3600, count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
    queue.on("error", (err) =>
      logger.error(`Notification queue error: ${err?.message}`)
    );

    worker = new Worker<DeliveryJob>(
      NOTIFICATION_QUEUE_NAME,
      async (job) => {
        await processor(job.data);
      },
      { connection: workerConnection, concurrency: 2 }
    );
    worker.on("error", (err) =>
      logger.error(`Notification worker error: ${err?.message}`)
    );
    worker.on("failed", (job, err) =>
      logger.error(
        `Notification job ${job?.id} failed (attempt ${job?.attemptsMade}): ${err?.message}`
      )
    );

    logger.info("Notification queue started");
  } catch (err) {
    logger.error("Notification queue could not start; delivering inline", err);
    queue = null;
    worker = null;
  }
};

/** True when jobs can be added right now. */
export const isNotificationQueueReady = () =>
  !!queue && queueConnection?.status === "ready";

/**
 * Adds the chunks as jobs (all or none). Returns false when the queue is not
 * available, so the caller delivers inline.
 */
export const enqueueDeliveries = async (jobs: DeliveryJob[]): Promise<boolean> => {
  if (!jobs.length) return true;
  if (!queue || !isNotificationQueueReady()) return false;

  try {
    await queue.addBulk(
      jobs.map((data, i) => ({
        name: "deliver",
        data,
        // Fixed id per chunk: the same chunk can never be queued twice.
        // (BullMQ ids may not contain ":".)
        opts: { jobId: `${data.notificationId}_${i}` },
      }))
    );
    return true;
  } catch (err) {
    logger.error("Queueing notification failed; delivering inline", err);
    return false;
  }
};

/** Graceful shutdown: lets running jobs finish, then closes connections. */
export const stopNotificationQueue = async () => {
  try {
    await worker?.close();
    await queue?.close();
  } catch (err) {
    logger.error("Closing notification queue failed", err);
  } finally {
    queueConnection?.disconnect();
    workerConnection?.disconnect();
    worker = null;
    queue = null;
  }
};
