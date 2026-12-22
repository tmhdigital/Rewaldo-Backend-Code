jest.mock("../app/modules/notification/notification.model", () => ({
  Notification: { create: jest.fn(), updateOne: jest.fn() },
  UserNotification: { insertMany: jest.fn() },
  NotificationSource: { SYSTEM: "SYSTEM" },
  NotificationType: { SYSTEM: "SYSTEM" },
}));
jest.mock("../helpers/socketEmitter", () => ({ emitToUsers: jest.fn() }));
jest.mock("../helpers/pushHelper", () => ({ pushToUsers: jest.fn() }));
jest.mock("../helpers/notificationQueue", () => ({ enqueueDeliveries: jest.fn() }));
jest.mock("../shared/logger", () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

import { Types } from "mongoose";
import {
  Notification,
  NotificationType,
  UserNotification,
} from "../app/modules/notification/notification.model";
import { emitToUsers } from "../helpers/socketEmitter";
import { pushToUsers } from "../helpers/pushHelper";
import { enqueueDeliveries } from "../helpers/notificationQueue";
import {
  deliverNotificationChunk,
  sendNotification,
  sendNotificationStrict,
} from "../helpers/notificationsHelper";

const NOTIFICATION_ID = new Types.ObjectId();
const ids = (n: number) => Array.from({ length: n }, () => new Types.ObjectId().toString());

beforeEach(() => {
  (Notification.create as jest.Mock).mockResolvedValue({
    _id: NOTIFICATION_ID,
    attachments: [],
    createdAt: new Date("2026-12-22T10:00:00Z"),
  });
  (Notification.updateOne as jest.Mock).mockResolvedValue({});
  (UserNotification.insertMany as jest.Mock).mockResolvedValue([]);
  (pushToUsers as jest.Mock).mockResolvedValue({ successCount: 1, failureCount: 0 });
  (enqueueDeliveries as jest.Mock).mockResolvedValue(false);
});

const input = (userIds: string[]) => ({
  userIds,
  title: "Hello",
  body: "World",
  type: NotificationType.SYSTEM,
});

describe("sendNotification", () => {
  it("saves the content once and delivers inline in chunks of 1,000 when there is no queue", async () => {
    const result = await sendNotification(input(ids(2500)));

    expect(Notification.create).toHaveBeenCalledTimes(1);
    expect(UserNotification.insertMany).toHaveBeenCalledTimes(3);
    expect(emitToUsers).toHaveBeenCalledTimes(3);
    expect(pushToUsers).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      recipientCount: 2500,
      queued: false,
      push: { successCount: 3, failureCount: 0 },
    });
  });

  it("only queues the chunks when the queue is available", async () => {
    (enqueueDeliveries as jest.Mock).mockResolvedValue(true);

    const result = await sendNotification(input(ids(2500)));

    const jobs = (enqueueDeliveries as jest.Mock).mock.calls[0][0];
    expect(jobs.map((j: any) => j.userIds.length)).toEqual([1000, 1000, 500]);
    expect(jobs[0].notificationId).toBe(NOTIFICATION_ID.toString());
    expect(UserNotification.insertMany).not.toHaveBeenCalled();
    expect(pushToUsers).not.toHaveBeenCalled();
    expect(result?.queued).toBe(true);
  });

  it("removes duplicate and invalid user ids", async () => {
    const [a] = ids(1);
    const result = await sendNotification(input([a, a, "not-an-id", ""]));
    expect(result?.recipientCount).toBe(1);
  });

  it("returns null without recipients", async () => {
    await expect(sendNotification(input([]))).resolves.toBeNull();
    expect(Notification.create).not.toHaveBeenCalled();
  });

  it("never throws, so the action that triggered it is not failed", async () => {
    (Notification.create as jest.Mock).mockRejectedValue(new Error("db down"));
    await expect(sendNotification(input(ids(1)))).resolves.toBeNull();
  });

  it("sendNotificationStrict does throw, for screens that must report it", async () => {
    (Notification.create as jest.Mock).mockRejectedValue(new Error("db down"));
    await expect(sendNotificationStrict(input(ids(1)))).rejects.toThrow("db down");
  });

  it("skips the push when channel.push is false", async () => {
    await sendNotification({ ...input(ids(1)), channel: { push: false } });
    expect(pushToUsers).not.toHaveBeenCalled();
    expect(emitToUsers).toHaveBeenCalledTimes(1);
  });
});

describe("deliverNotificationChunk (queue job)", () => {
  const job = () => ({
    notificationId: NOTIFICATION_ID.toString(),
    userIds: ids(2),
    title: "Hello",
    body: "World",
    type: "SYSTEM",
    attachments: [],
    createdAt: new Date().toISOString(),
    sendSocket: true,
    sendPush: true,
  });

  it("treats existing inbox rows (a retry) as done", async () => {
    (UserNotification.insertMany as jest.Mock).mockRejectedValue({
      writeErrors: [{ code: 11000 }, { code: 11000 }],
    });
    await expect(deliverNotificationChunk(job())).resolves.toEqual({
      successCount: 1,
      failureCount: 0,
    });
    expect(Notification.updateOne).toHaveBeenCalledWith(
      { _id: NOTIFICATION_ID },
      { $inc: { pushSuccessCount: 1, pushFailureCount: 0 } }
    );
  });

  it("throws on a real inbox error before sending anything, so a retry cannot double-push", async () => {
    (UserNotification.insertMany as jest.Mock).mockRejectedValue(new Error("db down"));
    await expect(deliverNotificationChunk(job())).rejects.toThrow("db down");
    expect(emitToUsers).not.toHaveBeenCalled();
    expect(pushToUsers).not.toHaveBeenCalled();
  });
});
