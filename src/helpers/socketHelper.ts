import { Server, Socket } from "socket.io";
import colors from "colors";
import { Secret } from "jsonwebtoken";
import config from "../config";
import { jwtHelper } from "./jwtHelper";
import { User } from "../app/modules/user/user.model";
import { logger } from "../shared/logger";
import {
  ACCOUNT_BLOCKED_MESSAGE,
  isAccountBlocked,
  sessionMatches,
} from "../app/modules/auth/accountGuard";
import { userRoom } from "./socketEmitter";

const socket = (io: Server) => {
  io.on("connection", async (socket: Socket) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (socket.handshake.headers.token as string);

      if (!token) {
        socket.emit("auth_error", "Authentication token required");
        return socket.disconnect(true);
      }

      const verifiedUser = jwtHelper.verifyToken(
        token,
        config.jwt.jwt_secret as Secret
      );

      if (!verifiedUser?.id) {
        socket.emit("auth_error", "Invalid token");
        return socket.disconnect(true);
      }

      const user = await User.findById(verifiedUser.id).select(
        "sessionId isDeleted status isSubMerchant merchantId"
      );
      if (!user) {
        socket.emit("auth_error", "User not found");
        return socket.disconnect(true);
      }

      // Same rules as the HTTP auth middleware: deleted / suspended / blocked
      // accounts and tokens of an ended session (logout, login elsewhere,
      // password reset) cannot connect.
      if (isAccountBlocked(user as any)) {
        socket.emit("auth_error", ACCOUNT_BLOCKED_MESSAGE);
        return socket.disconnect(true);
      }
      if (!(await sessionMatches((verifiedUser as any).sessionId, (user as any).sessionId))) {
        socket.emit("auth_error", "You are logged in from another device");
        return socket.disconnect(true);
      }

      // attach user info to socket (very important)
      socket.data.userId = verifiedUser.id;

      // Rooms: the user's own room, and for merchant staff also the
      // merchant's room (staff share the merchant's notifications and sales).
      // Socket.IO removes a socket from its rooms by itself on disconnect.
      const rooms = [userRoom(verifiedUser.id)];
      if ((user as any).isSubMerchant && (user as any).merchantId) {
        socket.data.merchantRoom = userRoom((user as any).merchantId);
        rooms.push(socket.data.merchantRoom);
      }
      await socket.join(rooms);

      logger.info(colors.blue(`User connected: ${verifiedUser.id}`));

      socket.on("disconnect", () => {
        logger.info(colors.red(`User disconnected: ${socket.data.userId}`));
      });
    } catch (error) {
      logger.error(error);
      socket.emit("auth_error", "Authentication failed");
      socket.disconnect(true);
    }
  });
};

export const socketHelper = { socket };
