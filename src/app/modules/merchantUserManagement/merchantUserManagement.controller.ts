import { Response } from "express";

import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { UserService } from "./merchantUserManagement.service";
import { auditLog, auditSnapshot, displayName } from "../auditLog/audit.helper";
import { User } from "../user/user.model";

const STAFF_AUDIT_FIELDS = ["firstName", "lastName", "email", "phone", "role", "pages", "status"];

// ---------------- Create User ----------------
 const createUser = catchAsync(async (req: any, res: Response) => {
  const data = await UserService.createUserToDB(
    req.body,
    req.user
  );

  const staff: any = data;
  auditLog(req, {
    action: "STAFF_ROLE_CREATED",
    target: { kind: "User", id: String(staff?._id), name: displayName(staff) },
    details: ({ actorName }) =>
      `${actorName} added staff "${displayName(staff)}"${staff?.role ? ` (${staff.role})` : ""}`,
    metadata: { role: staff?.role, email: staff?.email },
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.CREATED,
    message: "User created successfully",
    data: data,
  });
});


// ---------------- Get Merchant's Own Users ----------------
const getMyUsers = catchAsync(async (req: any, res: Response) => {
  const data = await UserService.getUsersByMerchant(
    req.user,
    req.query
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Users fetched successfully",
    data: data,
  });
});


// ---------------- Get Single User ----------------
const getSingleUser = catchAsync(async (req: any, res: Response) => {
  const data = await UserService.getSingleUser(req.params.id, req.user);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User fetched successfully",
    data: data,
  });
});


// ---------------- Update User ----------------
const updateUser = catchAsync(async (req: any, res: Response) => {
  const before = await auditSnapshot(User, req.params.id, STAFF_AUDIT_FIELDS);

  const data = await UserService.updateUser(req.params.id, req.body, req.user);

  auditLog(req, {
    action: "STAFF_ROLE_UPDATED",
    target: { kind: "User", id: req.params.id, name: displayName(before) },
    diff: { before, model: User, id: req.params.id, fields: STAFF_AUDIT_FIELDS },
    details: ({ after }) =>
      before?.role && after?.role && before.role !== after.role
        ? `Staff "${displayName(after)}" role changed: ${before.role} to ${after.role}`
        : `Staff "${displayName(after || before)}" updated`,
  });

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User updated successfully",
    data: data,
  });
});


// ---------------- Delete User ----------------
const deleteUser = catchAsync(async (req: any, res: Response) => {


  await UserService.deleteUser(req.params.id, req.user);


  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User deleted successfully",
  });


});



// ---------------- Toggle Status ----------------
 const toggleUserStatus = catchAsync(async (req: any, res: Response) => {
  const data = await UserService.toggleUserStatus(req.params.id, req.user);
  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User status updated successfully",
    data: data,
  });
});


export const MerchantUserManagementController = {
    createUser,
    getMyUsers,
    getSingleUser,
    updateUser,
    deleteUser,
    toggleUserStatus,
};
