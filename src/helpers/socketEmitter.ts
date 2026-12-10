import { Types } from "mongoose";
import { logger } from "../shared/logger";

/**
 * Socket.IO rooms: every connected socket joins `user:<id>` for its own user
 * (and staff also join their merchant's room, see socketHelper.ts).
 *
 * Emitting to a room reaches all of that user's open apps/tabs, on any PM2
 * worker (through the Redis adapter), and nobody else. This replaces the old
 * `io.emit("event::<userId>")` broadcasts (sent to every connected client)
 * and the `socketIds` list kept on the User document.
 */
export const userRoom = (userId: string | Types.ObjectId) =>
  `user:${userId.toString()}`;

type Id = string | Types.ObjectId | null | undefined;

export const emitToUser = (userId: Id, event: string, payload: unknown) => {
  emitToUsers([userId], event, payload);
};

export const emitToUsers = (userIds: Id[], event: string, payload: unknown) => {
  const io = global.io;
  if (!io) {
    logger.warn(`Socket.IO not ready, skipped "${event}"`);
    return;
  }

  const rooms = Array.from(
    new Set(userIds.filter(Boolean).map((id) => userRoom(id as string)))
  );
  if (!rooms.length) return;

  io.to(rooms).emit(event, payload);
};
