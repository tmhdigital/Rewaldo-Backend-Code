import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import ApiError from "../../../errors/ApiErrors";
import { AuditService } from "./audit.service";

// Admin Audit Logs table (5 columns)
const getAuditLogs = catchAsync(async (req, res) => {
  const data = await AuditService.getAuditLogList(req.query);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Audit logs retrieved successfully",
    data,
  });
});

// View Details popup
const getAuditLogById = catchAsync(async (req, res) => {
  const data = await AuditService.getAuditLogById(req.params.id);
  if (!data) throw new ApiError(StatusCodes.NOT_FOUND, "Audit log not found");

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Audit log retrieved successfully",
    data,
  });
});

const getAuditLogTier = catchAsync(async (req, res) => {
  const data = await AuditService.getAllLogsExceptMerchantTier(req.query);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Audit logs retrieved successfully (merchant logs excluded)",
    data: data,
  });
});

const getAuditLogsByUser = catchAsync(async (req, res) => {
  const user = req.user as { _id: string };

  if (!user?._id) {
    return sendResponse(res, {
      success: false,
      statusCode: StatusCodes.UNAUTHORIZED,
      message: "Unauthorized user",
      data: null,
    });
  }

  const data = await AuditService.getLogsByUserId(user._id, req.query);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "User audit logs retrieved successfully",
    data: data,
  });
});

export const AuditController = {
  getAuditLogs,
  getAuditLogById,
  getAuditLogsByUser,
  getAuditLogTier,
};
