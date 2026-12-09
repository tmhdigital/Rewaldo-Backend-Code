import { Schema, model, Document } from "mongoose";

/**
 * Email/phone signups wait here until the OTP is verified. Only then is a
 * row created in `users` (see verifyOtpToDB). Records not updated for 24 hours
 * are removed by the cleanupPendingSignups cron job.
 */
export interface IPendingSignup extends Document {
  firstName: string;
  lastName?: string;
  email?: string;
  phone?: string;
  password: string; // bcrypt hash
  role: string;
  country?: string;
  city?: string;
  referredId?: string;
  otpCode?: number | null;
  otpExpireAt?: Date | null;
  otpAttempts: number;
  otpSendCount: number;
  otpWindowStart?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const pendingSignupSchema = new Schema<IPendingSignup>(
  {
    firstName: { type: String, required: true },
    lastName: { type: String },
    email: { type: String, lowercase: true, trim: true, index: true },
    phone: { type: String, trim: true, index: true },
    password: { type: String, required: true, select: 0 },
    role: { type: String, required: true },
    country: { type: String },
    city: { type: String },
    referredId: { type: String },
    otpCode: { type: Number, default: null, select: 0 },
    otpExpireAt: { type: Date, default: null },
    otpAttempts: { type: Number, default: 0 },
    otpSendCount: { type: Number, default: 0 },
    otpWindowStart: { type: Date, default: null },
  },
  { timestamps: true }
);

// Cleanup cron deletes records untouched for 24 hours
pendingSignupSchema.index({ updatedAt: 1 });

export const PendingSignup = model<IPendingSignup>(
  "PendingSignup",
  pendingSignupSchema
);
