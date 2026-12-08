import { Schema, model, Types } from "mongoose";
import { AUDIT_SEVERITY, AUDIT_STATUS } from "./audit.constants";

export interface IAuditChange {
  field: string;
  before?: unknown;
  after?: unknown;
}

export interface IAuditLog {
  // ── Purane fields (tier history screens abhi bhi inhi ko parhti hain) ──
  actionType: string; // action key, jaise "GOOGLE_LOGIN" ya "CREATE_TIER"
  user?: Types.ObjectId; // actor ka userId
  details: string; // "Action Details": screen par dikhne wala message
  email?: string | null; // actor ka email

  // ── Naye fields ──
  category?: string;
  action?: string; // label, jaise "Google Login"
  status?: AUDIT_STATUS;
  severity?: AUDIT_SEVERITY; // sirf DB
  actor?: {
    userId?: Types.ObjectId;
    name?: string;
    email?: string | null;
    role?: string; // "System" jab cron ne kiya
  };
  target?: {
    kind?: string; // sirf DB: "User", "Tier", "Promotion"
    id?: Types.ObjectId | string;
    name?: string;
  };
  changes?: IAuditChange[]; // sirf DB: before / after
  metadata?: Record<string, unknown>; // sirf DB: delete hua record, reason, wagera
  context?: {
    platform?: string; // Web / Android / iOS / App / System
    device?: string; // "Web, Chrome" / "Android"
    ip?: string; // sirf DB
    forwardedFor?: string; // sirf DB: X-Forwarded-For header jaisa aaya
    userAgent?: string; // sirf DB
    appVersion?: string; // sirf DB
    deviceId?: string; // sirf DB
    sessionId?: string; // sirf DB (session ka hash, asal id nahi)
    requestId?: string; // sirf DB
  };
  createdAt?: Date;
  updatedAt?: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actionType: { type: String, required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: false },
    details: { type: String, required: true },
    email: { type: String, default: null },

    category: { type: String },
    action: { type: String },
    status: { type: String, enum: Object.values(AUDIT_STATUS) },
    severity: { type: String, enum: Object.values(AUDIT_SEVERITY) },
    actor: {
      userId: { type: Schema.Types.ObjectId, ref: "User" },
      name: { type: String },
      email: { type: String },
      role: { type: String },
    },
    target: {
      kind: { type: String },
      id: { type: Schema.Types.Mixed },
      name: { type: String },
    },
    changes: {
      type: [
        new Schema(
          {
            field: { type: String, required: true },
            before: { type: Schema.Types.Mixed },
            after: { type: Schema.Types.Mixed },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    metadata: { type: Schema.Types.Mixed },
    context: {
      platform: { type: String },
      device: { type: String },
      ip: { type: String },
      forwardedFor: { type: String },
      userAgent: { type: String },
      appVersion: { type: String },
      deviceId: { type: String },
      sessionId: { type: String },
      requestId: { type: String },
    },
  },
  { timestamps: true }
);

// Admin list: naye format ke logs, newest first
auditLogSchema.index({ category: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });
// Tier history screens (actionType + user)
auditLogSchema.index({ user: 1, actionType: 1, createdAt: -1 });
auditLogSchema.index({ "target.id": 1, createdAt: -1 });

export const AuditLog = model<IAuditLog>("AuditLog", auditLogSchema);
