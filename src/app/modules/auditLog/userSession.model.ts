import { Schema, model, Types } from "mongoose";

// Har login ka ek record. Sirf DB mein rehta hai, kisi screen par nahi dikhta.
// Kuch bhi delete nahi hota: khatam session ka status badalta hai.

export enum SESSION_STATUS {
  ACTIVE = "active",
  ENDED = "ended",
  EXPIRED = "expired",
}

export enum SESSION_END_REASON {
  LOGOUT = "logout",
  NEW_LOGIN = "new_login", // app ek waqt mein ek hi device par login rakhti hai
  EXPIRED = "expired", // lambe arse tak koi activity nahi
  ACCOUNT_DELETED = "account_deleted",
  PASSWORD_RESET = "password_reset", // password reset: sab devices logout
}

export interface IUserSession {
  userId: Types.ObjectId;
  role?: string;
  sessionHash: string; // User.sessionId jaisa sha256 hash, asal id nahi
  loginMethod: "password" | "google" | "apple";
  platform?: string;
  device?: string;
  ip?: string;
  forwardedFor?: string;
  userAgent?: string;
  appVersion?: string;
  deviceId?: string;
  loginAt: Date;
  lastActiveAt: Date;
  logoutAt?: Date;
  endReason?: SESSION_END_REASON;
  durationSeconds?: number;
  status: SESSION_STATUS;
}

const userSessionSchema = new Schema<IUserSession>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String },
    sessionHash: { type: String, required: true },
    loginMethod: { type: String, enum: ["password", "google", "apple"], required: true },
    platform: { type: String },
    device: { type: String },
    ip: { type: String },
    forwardedFor: { type: String },
    userAgent: { type: String },
    appVersion: { type: String },
    deviceId: { type: String },
    loginAt: { type: Date, required: true },
    lastActiveAt: { type: Date, required: true },
    logoutAt: { type: Date },
    endReason: { type: String, enum: Object.values(SESSION_END_REASON) },
    durationSeconds: { type: Number },
    status: {
      type: String,
      enum: Object.values(SESSION_STATUS),
      default: SESSION_STATUS.ACTIVE,
    },
  },
  { timestamps: true }
);

userSessionSchema.index({ sessionHash: 1 });
userSessionSchema.index({ userId: 1, status: 1 });
userSessionSchema.index({ status: 1, lastActiveAt: 1 }); // expiry cron

export const UserSession = model<IUserSession>("UserSession", userSessionSchema);
