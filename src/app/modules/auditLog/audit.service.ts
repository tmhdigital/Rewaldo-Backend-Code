import { Types } from "mongoose";

import { AuditLog } from "./audit.model";
import QueryBuilder from "../../../utils/queryBuilder";
import { User } from "../user/user.model";
import { AUDIT_VISIBLE_MONTHS } from "./audit.constants";

// ─── Purana helper ──────────────────────────────────────────────────────────
// Naye logs ke liye audit.helper.ts ka auditLog() use karo. Ye sirf is liye
// rakha hai ke koi purani jagah abhi bhi isay bula rahi ho to toote nahi.
const createLog = async (
  userIdOrEmail: string,
  actionType: string,
  details: string
) => {
  let userId: Types.ObjectId | undefined;
  let email: string | null = null;

  if (Types.ObjectId.isValid(userIdOrEmail)) {
    const user = await User.findById(userIdOrEmail).select("email");
    if (user) {
      userId = user._id;
      email = user?.email ?? null;
    }
  } else {
    email = userIdOrEmail;
  }

  return AuditLog.create({ actionType, details, user: userId, email });
};

// ─── Admin "Audit Logs" screen ──────────────────────────────────────────────

const TIER_ACTION_TYPES = ["CREATE_TIER", "UPDATE_TIER", "DELETE_TIER"];

// Screen par sirf pichle 6 mahine ke naye format wale logs. DB se kuch
// delete nahi hota: purane logs DB mein rehte hain, bas yahan nahi aate.
const visibleLogsFilter = () => {
  const from = new Date();
  from.setMonth(from.getMonth() - AUDIT_VISIBLE_MONTHS);
  return { category: { $exists: true }, createdAt: { $gte: from } };
};

const toPage = (query: Record<string, unknown>) => {
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
};

/** Table: sirf 5 columns ka data. Baqi kuch API se bahar nahi jata. */
const getAuditLogList = async (query: Record<string, unknown>) => {
  const { limit, page, skip } = toPage(query);
  const filter = visibleLogsFilter();

  const [rows, total] = await Promise.all([
    AuditLog.find(filter)
      .select("createdAt actor.name actor.email email category action status")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return {
    meta: { page, limit, total, totalPage: Math.ceil(total / limit) },
    data: rows.map((log) => ({
      _id: log._id,
      timestamp: log.createdAt,
      user: {
        name: log.actor?.name || "",
        email: log.actor?.email || log.email || "",
      },
      category: log.category,
      actionType: log.action,
      status: log.status,
    })),
  };
};

/** View Details popup: table ke 5 + role, action details, device. Bas. */
const getAuditLogById = async (id: string) => {
  if (!Types.ObjectId.isValid(id)) return null;

  const log = await AuditLog.findOne({ _id: id, ...visibleLogsFilter() })
    .select(
      "createdAt actor.name actor.email actor.role email category action status details context.device"
    )
    .lean();

  if (!log) return null;

  return {
    _id: log._id,
    timestamp: log.createdAt,
    user: {
      name: log.actor?.name || "",
      email: log.actor?.email || log.email || "",
    },
    category: log.category,
    actionType: log.action,
    status: log.status,
    role: log.actor?.role || "",
    actionDetails: log.details,
    device: log.context?.device || "",
  };
};

// ─── Tier history (admin aur merchant dashboard ki Tier screens) ────────────
// Response pehle jaisa: actionType, details, email. Naye DB-only fields
// (changes, IP, session) yahan se bahar nahi jate.

const LEGACY_FIELDS = "actionType user details email createdAt updatedAt";

const getAllLogsExceptMerchantTier = async (query: Record<string, unknown>) => {
  const allowedRoles = ["VIEW_ADMIN", "ADMIN_SELL", "ADMIN_REP", "SUPER_ADMIN", "ADMIN"];

  const users = await User.find({ role: { $in: allowedRoles } }, { _id: 1 });
  const userIds = users.map((u) => u._id);

  const auditQuery = new QueryBuilder(
    AuditLog.find({
      user: { $in: userIds },
      actionType: { $in: TIER_ACTION_TYPES },
    }).select(LEGACY_FIELDS),
    query
  )
    .search(["actionType", "details"])
    .filter()
    .sort()
    .paginate();

  const result = await auditQuery.modelQuery;
  const pagination = await auditQuery.getPaginationInfo();

  return { meta: pagination, data: result };
};

// Merchant dashboard ki tier history. Pehle merchant ke sirf tier logs hi
// bante thay; ab login / promotion ke logs bhi bante hain, is liye yahan
// tier actions tak mehdood kiya taake screen pehle jaisi rahe.
const getLogsByUserId = async (userId: string, query: Record<string, unknown>) => {
  const auditQuery = new QueryBuilder(
    AuditLog.find({ user: userId, actionType: { $in: TIER_ACTION_TYPES } }),
    query
  )
    .search(["actionType", "details"])
    .filter()
    .sort()
    .paginate()
    .fields();

  const result = await auditQuery.modelQuery;
  const pagination = await auditQuery.getPaginationInfo();

  const formattedData = result.map((log: any) => ({
    _id: log._id,
    actionType: log.actionType,
    details: log.details,
    email: log.email,
    createdAt: log.createdAt,
  }));

  return { meta: pagination, data: formattedData };
};

export const AuditService = {
  createLog,
  getAuditLogList,
  getAuditLogById,
  getAllLogsExceptMerchantTier,
  getLogsByUserId,
};
