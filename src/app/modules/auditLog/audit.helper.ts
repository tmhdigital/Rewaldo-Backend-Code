// ============================================================================
// Audit log helper
// ----------------------------------------------------------------------------
// Controller apna kaam poora karne ke baad ek line likhta hai:
//
//   auditLog(req, { action: "PROMOTION_CREATED", details: ..., target: ... });
//
// Rules:
//  - auditLog() kabhi await nahi hota aur kabhi throw nahi karta. Log
//    background mein likha jata hai (setImmediate), is liye response ka
//    waqt nahi badalta, aur log fail ho to user ki request fail nahi hoti.
//  - Password, OTP, token kabhi save nahi hote. Phone / card mask hote hain.
//  - Actor ka naam, email aur role log ke andar copy hote hain, taake user
//    delete ho jaye tab bhi log saaf rahe.
// ============================================================================

import crypto from "crypto";
import jwt from "jsonwebtoken";
import { Request } from "express";
import { Model, Types } from "mongoose";

import { logger } from "../../../shared/logger";
import { User } from "../user/user.model";
import { AuditLog, IAuditChange, IAuditLog } from "./audit.model";
import {
  AUDIT_ACTIONS,
  AUDIT_STATUS,
  AuditActionKey,
  MASK_KEY_PATTERN,
  SENSITIVE_KEY_PATTERN,
} from "./audit.constants";
import { UserSession, SESSION_STATUS } from "./userSession.model";

// ─── Types ──────────────────────────────────────────────────────────────────

export type AuditActor = {
  userId?: Types.ObjectId | string;
  name?: string;
  email?: string | null;
  role?: string;
};

type AnyRecord = Record<string, any>;

export type AuditDetails =
  | string
  | ((p: { actorName: string; before?: AnyRecord | null; after?: AnyRecord | null }) => string);

export interface AuditInput {
  action: AuditActionKey;
  details: AuditDetails;
  status?: AUDIT_STATUS;
  // Na diya to req.user. "system" cron jobs ke liye.
  actor?: AuditActor | "system";
  target?: { kind: string; id?: Types.ObjectId | string; name?: string };
  // Before/after: `before` action se pehle auditSnapshot() se lo. `after`
  // na diya to background mein `model` se dobara parha jata hai.
  diff?: {
    before?: AnyRecord | null;
    after?: AnyRecord | null;
    model?: Model<any>;
    id?: Types.ObjectId | string;
    fields?: string[];
  };
  changes?: IAuditChange[];
  metadata?: AnyRecord;
  // Login par naye session ka hash (token abhi header mein nahi hota)
  sessionHash?: string;
}

type RequestContext = NonNullable<IAuditLog["context"]>;

// ─── Public API ─────────────────────────────────────────────────────────────

/** Log likhta hai, background mein. Kabhi throw nahi karta. */
export const auditLog = (req: Request | null | undefined, input: AuditInput): void => {
  try {
    const context = req ? buildRequestContext(req, input.sessionHash) : SYSTEM_CONTEXT;
    const actor = resolveActor(req, input.actor);

    setImmediate(() => {
      writeLog(actor, context, input).catch((error) =>
        logger.error(`[AUDIT] ${input.action} log save nahi hua: ${error?.message}`)
      );
    });
  } catch (error: any) {
    logger.error(`[AUDIT] ${input?.action} log tayar nahi hua: ${error?.message}`);
  }
};

/**
 * Update / delete se pehle record ki copy. Kabhi throw nahi karta: na mile
 * ya error aaye to null, aur action waise hi chalta hai.
 */
export const auditSnapshot = async (
  model: Model<any>,
  id: unknown,
  fields?: string[]
): Promise<AnyRecord | null> => {
  try {
    if (!id || !Types.ObjectId.isValid(String(id))) return null;
    const query = model.findById(String(id));
    if (fields?.length) query.select(fields.join(" "));
    return (await query.lean()) as AnyRecord | null;
  } catch (error: any) {
    logger.error(`[AUDIT] snapshot nahi mila: ${error?.message}`);
    return null;
  }
};

/** User ka dikhane wala naam: merchant ka business name, warna first + last. */
export const displayName = (u?: AnyRecord | null): string => {
  if (!u) return "";
  const person = [u.firstName, u.lastName].filter(Boolean).join(" ").trim();
  const isMerchant = typeof u.role === "string" && u.role.includes("MERCHANT");
  if (isMerchant && u.businessName) return u.businessName;
  return person || u.businessName || u.email || "";
};

/** JWT ke andar wale sessionId ka sha256: wahi jo User.sessionId mein hai. */
export const sessionHashFromToken = (token?: string | null): string | undefined => {
  try {
    if (!token) return undefined;
    const raw = token.startsWith("Bearer ") ? token.slice(7).trim() : token.trim();
    const decoded = jwt.decode(raw) as { sessionId?: string } | null;
    if (!decoded?.sessionId) return undefined;
    return crypto.createHash("sha256").update(String(decoded.sessionId)).digest("hex");
  } catch {
    return undefined;
  }
};

// ─── Request context ────────────────────────────────────────────────────────

const SYSTEM_CONTEXT: RequestContext = { platform: "System", device: "System" };

const header = (req: Request, name: string): string | undefined => {
  const value = req.headers[name];
  const str = Array.isArray(value) ? value[0] : value;
  return typeof str === "string" && str.trim() ? str.trim().slice(0, 200) : undefined;
};

const detectBrowser = (ua: string): string | undefined => {
  if (/Edg\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser/.test(ua)) return "Samsung Internet";
  if (/Chrome\//.test(ua)) return "Chrome";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Safari\//.test(ua)) return "Safari";
  return undefined;
};

const normalizePlatform = (value?: string): string | undefined => {
  if (!value) return undefined;
  const v = value.toLowerCase();
  if (v === "android") return "Android";
  if (v === "ios") return "iOS";
  if (v === "web") return "Web";
  return value.slice(0, 20);
};

const buildRequestContext = (req: Request, sessionHash?: string): RequestContext => {
  const ua = header(req, "user-agent") || "";
  // req.ip asal connection ka IP hai. X-Forwarded-For client khud bhi bhej
  // sakta hai, is liye alag field mein rakha (sirf DB).
  const ip = req.ip || req.socket?.remoteAddress || undefined;
  const forwardedFor = header(req, "x-forwarded-for");

  let platform = normalizePlatform(header(req, "x-platform"));
  const browser = detectBrowser(ua);

  if (!platform) {
    if (/okhttp/i.test(ua)) platform = "Android";
    else if (/CFNetwork|Darwin/i.test(ua)) platform = "iOS";
    else if (/Dart\//i.test(ua)) platform = "App";
    else if (/Mozilla\//.test(ua) && browser) platform = "Web";
    else platform = "Unknown";
  }

  let device: string;
  if (platform === "Web") device = browser ? `Web, ${browser}` : "Web";
  else if (platform === "Android" || platform === "iOS") device = `App, ${platform}`;
  else device = platform;

  return {
    platform,
    device,
    ip,
    forwardedFor,
    userAgent: ua ? ua.slice(0, 300) : undefined,
    appVersion: header(req, "x-app-version"),
    deviceId: header(req, "x-device-id"),
    // Poora header: JWT ~290 characters ka hota hai, header() 200 par kaat deta
    sessionId: sessionHash || sessionHashFromToken(req.headers.authorization),
    requestId: req.requestId,
  };
};

/** Session record ke liye device ki info (session / request id ke baghair). */
export const auditDeviceContext = (req: Request) => {
  const { platform, device, ip, forwardedFor, userAgent, appVersion, deviceId } =
    buildRequestContext(req);
  return { platform, device, ip, forwardedFor, userAgent, appVersion, deviceId };
};

const resolveActor = (req: Request | null | undefined, actor?: AuditActor | "system"): AuditActor => {
  if (actor === "system") return { name: "System", role: "System" };
  const fromReq = (req?.user as AnyRecord | undefined) || {};
  return {
    userId: actor?.userId ?? fromReq._id,
    name: actor?.name,
    email: actor?.email ?? fromReq.email,
    role: actor?.role ?? fromReq.role,
  };
};

// ─── Sanitizing ─────────────────────────────────────────────────────────────

const maskValue = (value: unknown): unknown => {
  if (value === null || value === undefined) return value;
  const s = String(value);
  if (s.length <= 6) return "xxxx";
  return `${s.slice(0, 6)}xxxx${s.slice(-3)}`;
};

/** Password / OTP / token hatata hai, phone / card mask karta hai. */
export const sanitize = (value: unknown, depth = 0): unknown => {
  if (value === null || value === undefined) return value;
  if (depth > 5) return "[...]";
  if (value instanceof Types.ObjectId) return value.toString();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (typeof value === "object") {
    if (typeof (value as any).toHexString === "function") return String(value);
    const source =
      typeof (value as any).toObject === "function" ? (value as any).toObject() : value;
    const out: AnyRecord = {};
    for (const [key, v] of Object.entries(source as AnyRecord)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) continue;
      out[key] = MASK_KEY_PATTERN.test(key) ? maskValue(v) : sanitize(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string" && value.length > 2000) return `${value.slice(0, 2000)}...`;
  return value;
};

const IGNORED_DIFF_KEYS = new Set(["_id", "__v", "createdAt", "updatedAt"]);

const comparable = (v: unknown): string => {
  try {
    return JSON.stringify(sanitize(v)) ?? "undefined";
  } catch {
    return String(v);
  }
};

/** Sirf badle hue fields: [{ field, before, after }]. */
export const buildChanges = (
  before?: AnyRecord | null,
  after?: AnyRecord | null,
  fields?: string[]
): IAuditChange[] => {
  // Purani copy na mili to kya badla ye maloom nahi: khali chhodo, warna har
  // field "badla hua" lagta.
  if (!before) return [];
  const keys =
    fields ??
    Array.from(new Set([...Object.keys(before || {}), ...Object.keys(after || {})]));

  const changes: IAuditChange[] = [];
  for (const key of keys) {
    if (IGNORED_DIFF_KEYS.has(key) || SENSITIVE_KEY_PATTERN.test(key)) continue;
    const b = before?.[key];
    const a = after?.[key];
    if (comparable(b) === comparable(a)) continue;
    const mask = MASK_KEY_PATTERN.test(key);
    changes.push({
      field: key,
      before: mask ? maskValue(b) : sanitize(b),
      after: mask ? maskValue(a) : sanitize(a),
    });
  }
  return changes;
};

// ─── Writer ─────────────────────────────────────────────────────────────────

const writeLog = async (actor: AuditActor, context: RequestContext, input: AuditInput) => {
  const definition = AUDIT_ACTIONS[input.action];

  // Actor ki details request mein nahi hoti (sirf id / email / role), naam
  // yahan background mein parhte hain.
  if (actor.userId && (!actor.name || !actor.role || !actor.email)) {
    const u = await User.findById(String(actor.userId))
      .select("firstName lastName businessName email role")
      .lean<AnyRecord>();
    if (u) {
      actor.name = actor.name || displayName(u);
      actor.email = actor.email || u.email || null;
      actor.role = actor.role || u.role;
    }
  }

  // Before / after
  const before = input.diff?.before ?? null;
  let after = input.diff?.after ?? null;
  if (input.diff && after === null && input.diff.model && input.diff.id) {
    after = await auditSnapshot(input.diff.model, input.diff.id, input.diff.fields);
  }
  const changes =
    input.changes ?? (input.diff ? buildChanges(before, after, input.diff.fields) : undefined);

  const actorName = actor.name || actor.email || "Unknown user";
  const details =
    typeof input.details === "function"
      ? input.details({ actorName, before, after })
      : input.details;

  const userId =
    actor.userId && Types.ObjectId.isValid(String(actor.userId))
      ? new Types.ObjectId(String(actor.userId))
      : undefined;

  await AuditLog.create({
    // purane fields
    actionType: input.action,
    user: userId,
    details: details || definition.label,
    email: actor.email ?? null,
    // naye fields
    category: definition.category,
    action: definition.label,
    status: input.status ?? AUDIT_STATUS.SUCCESS,
    severity: definition.severity,
    actor: {
      userId,
      name: actor.name || undefined,
      email: actor.email || undefined,
      role: actor.role,
    },
    target: input.target
      ? {
          kind: input.target.kind,
          id: input.target.id ? String(input.target.id) : undefined,
          name: input.target.name,
        }
      : undefined,
    changes: changes?.length ? changes : undefined,
    metadata: input.metadata ? (sanitize(input.metadata) as AnyRecord) : undefined,
    context,
  });

  // Logged-in user ne kuch kiya: session ki "last activity" aage karo
  if (context.sessionId && !input.sessionHash) {
    await UserSession.updateOne(
      { sessionHash: context.sessionId, status: SESSION_STATUS.ACTIVE },
      { $set: { lastActiveAt: new Date() } }
    );
  }
};

// ─── Shared events ──────────────────────────────────────────────────────────

// Referral lag gaya: referrer ka naam background mein dhundo
export const auditReferral = (req: Request, userId: unknown, referralId: unknown) => {
  if (typeof referralId !== 'string' || !referralId) return;
  setImmediate(async () => {
    try {
      const referrer: AnyRecord | null = await User.findOne({ referenceId: referralId })
        .select('firstName lastName')
        .lean<AnyRecord>();
      const referrerName = [referrer?.firstName, referrer?.lastName].filter(Boolean).join(' ');
      auditLog(req, {
        action: 'REFERRAL_APPLIED',
        actor: { userId: userId as string },
        target: { kind: 'User', id: referrer?._id, name: referrerName },
        details: `Referral code ${referralId} applied${referrerName ? ` (referred by ${referrerName})` : ''}`,
        metadata: { referralCode: referralId, referrerName },
      });
    } catch {
      // audit kabhi request ko affect nahi karta
    }
  });
};
