import { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { UserService } from "./userManagement.service";
import { auditLog, auditSnapshot, displayName } from "../auditLog/audit.helper";
import { User } from "../user/user.model";
import { endSessionsForUser } from "../auditLog/userSession.service";

const PERSON_FIELDS = ["firstName", "lastName", "businessName", "email", "role"];
const diffFields = (payload: Record<string, unknown>) =>
  Object.keys(payload || {}).filter((k) => !["password", "confirmPassword", "data"].includes(k));

import ApiError from "../../../errors/ApiErrors";


// create user
const createUser = catchAsync(async (req: any, res: any) => {
  const creator = req.user; // logged-in merchant or admin


  const data = await UserService.createUserToDB(req.body, creator);

  // Merchant apne staff banata hai (/merchantrole), admin naye admin users
  const byMerchant = String(creator?.role || "").includes("MERCHANT");
  const created: any = data;
  auditLog(req, {
    action: byMerchant ? "STAFF_ROLE_CREATED" : "ADMIN_CREATED",
    target: { kind: "User", id: String(created?._id), name: displayName(created) },
    details: ({ actorName }) =>
      byMerchant
        ? `${actorName} added staff "${displayName(created)}" (${created?.role})`
        : `${actorName} created admin "${displayName(created)}" (${created?.role})`,
    metadata: { role: created?.role, email: created?.email },
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.CREATED,
    message: "User created successfully",
    data: data,
  });
});



const createMerchant = catchAsync(async (req: any, res: any) => {
  const creator = req.user; // logged-in user creating the merchant
  const data = await UserService.createMerchantToDB(req.body, creator);

  // Audit log
  auditLog(req, {
    action: "MERCHANT_CREATED",
    target: { kind: "User", id: String((data as any)?._id), name: data.businessName },
    details: ({ actorName }) => `${actorName} created merchant "${data.businessName}"`,
    metadata: { email: data.email, businessName: data.businessName },
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.CREATED,
    message: "Merchant created successfully",
    data: data,
  });
});



// get all users
const getAllUsers = catchAsync(async (req: Request, res: Response) => {
  const requestingUserRole = (req.user as any)?.role || "ADMIN";

  // pass query params
  const data = await UserService.getAllUsersFromDB(requestingUserRole, req.query);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Users retrieved successfully",
    data: data,
  });
});


// get single user
const getSingleUser = catchAsync(async (req: Request, res: Response) => {
  const data = await UserService.getSingleUserFromDB(req.params.id);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User retrieved successfully",
    data: data,
  });
});

// update user
const updateUser = catchAsync(async (req: any, res: Response) => {
  const fields = diffFields(req.body);
  const before = await auditSnapshot(User, req.params.id, [...fields, ...PERSON_FIELDS]);

  const data = await UserService.updateUserToDB(req.params.id, req.body);

  if (!data) {
    throw new ApiError(StatusCodes.NOT_FOUND, "User not found");
  }

  // Purani copy mili ho tabhi role change keh sakte hain
  const roleChanged =
    Boolean(before) && req.body?.role !== undefined && before?.role !== req.body.role;
  auditLog(req, {
    action: roleChanged ? "ADMIN_ROLE_CHANGED" : "ADMIN_UPDATED",
    target: { kind: "User", id: req.params.id, name: displayName(before) },
    diff: { before, model: User, id: req.params.id, fields },
    details: roleChanged
      ? `${displayName(before)}'s role: ${before?.role ?? "-"} to ${req.body.role}`
      : `Admin "${displayName(before)}" updated`,
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User updated successfully",
    data: data,
  });
});


// delete user
const deleteUser = catchAsync(async (req: any, res: any) => {
  const deletedRecord = await auditSnapshot(User, req.params.id);

  const data = await UserService.deleteUserFromDB(req.params.id);

  auditLog(req, {
    action: "ADMIN_DELETED",
    target: { kind: "User", id: req.params.id, name: displayName(deletedRecord) },
    details: `Admin "${displayName(deletedRecord) || req.params.id}" deleted`,
    metadata: { deletedRecord },
  });
  endSessionsForUser(req.params.id);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User deleted successfully",
    data: data,
  });
});


// toggle user status
const toggleUserStatus = catchAsync(async (req: any, res: any) => {
  const before = await auditSnapshot(User, req.params.id, [...PERSON_FIELDS, "status"]);

  const data = await UserService.toggleUserStatusFromDB(req.params.id);

  auditLog(req, {
    action: "ADMIN_STATUS_CHANGED",
    target: { kind: "User", id: req.params.id, name: displayName(before) },
    diff: { before, after: { status: data.status }, fields: ["status"] },
    details: `${displayName(before) || data.email}: status ${before?.status ?? "-"} to ${data.status}`,
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User status updated successfully",
    data: data,
  });
});


const getAllMerchants = catchAsync(async (req, res) => {
  const data = await UserService.getAllMerchants(req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "All merchants retrieved successfully",
    data: data.allmerchants,
    pagination: data.pagination,
  });
});

const getSingleMerchant = catchAsync(async (req, res) => {
  const data = await UserService.getSingleMerchant(req.params.id);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant retrieved successfully",
    data: data,
  });
});

const updateMerchant = catchAsync(async (req, res) => {
  const fields = diffFields(req.body);
  const before = await auditSnapshot(User, req.params.id, [...fields, ...PERSON_FIELDS]);

  const data = await UserService.updateMerchant(
    req.params.id,
    req.body
  );

  auditLog(req, {
    action: "MERCHANT_UPDATED",
    target: { kind: "User", id: req.params.id, name: displayName(before) },
    diff: { before, model: User, id: req.params.id, fields },
    details: ({ actorName }) => `${actorName} updated ${displayName(before) || "merchant"} details`,
  });
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant updated successfully",
    data: data,
  });
});

const deleteMerchant = catchAsync(async (req, res) => {
  await UserService.deleteMerchant(req.params.id);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant deleted successfully",
  });
});

const toggleMerchantStatus = catchAsync(async (req, res) => {
  const before = await auditSnapshot(User, req.params.id, [...PERSON_FIELDS, "status"]);

  const data = await UserService.toggleMerchantStatus(req.params.id);

  auditLog(req, {
    action: "MERCHANT_STATUS_CHANGED",
    target: { kind: "User", id: req.params.id, name: displayName(before) },
    diff: { before, model: User, id: req.params.id, fields: ["status"] },
    details: ({ after }) =>
      `${displayName(before) || "Merchant"}: status ${before?.status ?? "-"} to ${after?.status ?? "-"}`,
  });
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant status updated successfully",
    data: data,
  });
});





export const UserController = {
  createUser,
  createMerchant,
  getAllUsers,
  getSingleUser,
  updateUser,
  deleteUser,
  toggleUserStatus,
   getAllMerchants,
  getSingleMerchant,
  updateMerchant,
  deleteMerchant,
  toggleMerchantStatus,
};
