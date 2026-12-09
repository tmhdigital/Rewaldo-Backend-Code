// UserSession record: login par banta hai, logout / naye login / expiry par
// band hota hai. Sab kuch background mein, kabhi throw nahi karta, taake
// login aur logout ka kaam pehle jaisa rahe.

import { Request } from "express";
import { Types } from "mongoose";

import { logger } from "../../../shared/logger";
import { auditDeviceContext, sessionHashFromToken } from "./audit.helper";
import { SESSION_END_REASON, SESSION_STATUS, UserSession } from "./userSession.model";
import { SESSION_INACTIVE_DAYS } from "./audit.constants";

type LoginMethod = "password" | "google" | "apple";

// loginAt se logoutAt tak ke seconds (Mongo pipeline update)
const durationExpr = (endExpr: unknown) => ({
  $round: [{ $divide: [{ $subtract: [endExpr, "$loginAt"] }, 1000] }, 0],
});

const runInBackground = (label: string, task: () => Promise<unknown>) => {
  setImmediate(() => {
    task().catch((error) => logger.error(`[SESSION] ${label} fail: ${error?.message}`));
  });
};

/**
 * Naya session shuru. App ek waqt mein ek hi device par login rakhti hai, is
 * liye is user ke purane active sessions "new_login" ke saath band hote hain.
 * Naye session ka hash wapas deta hai (login ke audit log ke liye).
 */
export const startUserSession = (
  req: Request,
  p: { userId: Types.ObjectId | string; role?: string; accessToken?: string; loginMethod: LoginMethod }
): string | undefined => {
  try {
    const sessionHash = sessionHashFromToken(p.accessToken);
    if (!sessionHash || !p.userId) return undefined;

    const device = auditDeviceContext(req);
    const userId = new Types.ObjectId(String(p.userId));

    const now = new Date();

    runInBackground("start", async () => {
      await UserSession.create({
        userId,
        role: p.role,
        sessionHash,
        loginMethod: p.loginMethod,
        ...device,
        loginAt: now,
        lastActiveAt: now,
        status: SESSION_STATUS.ACTIVE,
      });
      // Sirf is login se PEHLE wale sessions band. Do login ek saath hon to
      // dono ek doosre ko band nahi karte: baad wala login hi active rehta
      // hai, bilkul User.sessionId ki tarah.
      await UserSession.updateMany(
        {
          userId,
          status: SESSION_STATUS.ACTIVE,
          sessionHash: { $ne: sessionHash },
          loginAt: { $lte: now },
        },
        [
          {
            $set: {
              status: SESSION_STATUS.ENDED,
              endReason: SESSION_END_REASON.NEW_LOGIN,
              logoutAt: now,
              durationSeconds: durationExpr(now),
            },
          },
        ]
      );
    });

    return sessionHash;
  } catch (error: any) {
    logger.error(`[SESSION] start tayar nahi hua: ${error?.message}`);
    return undefined;
  }
};

/** Logout: request ke token wala session band. */
export const endUserSession = (req: Request): void => {
  const sessionHash = sessionHashFromToken(req.headers.authorization);
  if (!sessionHash) return;

  runInBackground("end", async () => {
    const now = new Date();
    await UserSession.updateOne({ sessionHash, status: SESSION_STATUS.ACTIVE }, [
      {
        $set: {
          status: SESSION_STATUS.ENDED,
          endReason: SESSION_END_REASON.LOGOUT,
          logoutAt: now,
          lastActiveAt: now,
          durationSeconds: durationExpr(now),
        },
      },
    ]);
  });
};

/** Account delete ya password reset: us user ke saare active sessions band. */
export const endSessionsForUser = (
  userId: unknown,
  reason: SESSION_END_REASON = SESSION_END_REASON.ACCOUNT_DELETED
): void => {
  if (!userId || !Types.ObjectId.isValid(String(userId))) return;

  runInBackground("end-all", async () => {
    const now = new Date();
    await UserSession.updateMany(
      { userId: new Types.ObjectId(String(userId)), status: SESSION_STATUS.ACTIVE },
      [
        {
          $set: {
            status: SESSION_STATUS.ENDED,
            endReason: reason,
            logoutAt: now,
            durationSeconds: durationExpr(now),
          },
        },
      ]
    );
  });
};

/** Refresh token se naya access token: user abhi active hai. */
export const touchUserSession = (token?: string | null): void => {
  const sessionHash = sessionHashFromToken(token);
  if (!sessionHash) return;

  runInBackground("touch", () =>
    UserSession.updateOne(
      { sessionHash, status: SESSION_STATUS.ACTIVE },
      { $set: { lastActiveAt: new Date() } }
    )
  );
};

/**
 * Cron: jo session SESSION_INACTIVE_DAYS se istemal nahi hua, "expired".
 * Mobile users aam tor par logout nahi karte, is liye ye zaroori hai.
 * Session ki lambai loginAt se lastActiveAt tak gini jati hai.
 */
export const expireInactiveSessions = async (): Promise<number> => {
  const cutoff = new Date(Date.now() - SESSION_INACTIVE_DAYS * 24 * 60 * 60 * 1000);
  const result = await UserSession.updateMany(
    { status: SESSION_STATUS.ACTIVE, lastActiveAt: { $lt: cutoff } },
    [
      {
        $set: {
          status: SESSION_STATUS.EXPIRED,
          endReason: SESSION_END_REASON.EXPIRED,
          logoutAt: "$lastActiveAt",
          durationSeconds: durationExpr("$lastActiveAt"),
        },
      },
    ]
  );
  return result.modifiedCount ?? 0;
};
