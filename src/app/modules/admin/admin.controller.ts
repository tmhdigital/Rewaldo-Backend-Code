import { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { AdminService } from "./admin.service";
import { AdminCustomerService } from "./customer.service";
import { AdminMerchantService } from "./merchant.service";
import { AdminAnalyticsService } from "./analytics.service";
import { JwtPayload } from "jsonwebtoken";
import { auditLog, auditSnapshot, displayName } from "../auditLog/audit.helper";
import { AuditActionKey } from "../auditLog/audit.constants";
import { User } from "../user/user.model";
import { endSessionsForUser } from "../auditLog/userSession.service";

// Admin ne kisi user ko badla: request ki keys hi before/after ke fields
const SKIP_DIFF_KEYS = ["data", "password", "confirmPassword"];
const changedKeys = (payload: Record<string, unknown>) =>
  Object.keys(payload || {}).filter((key) => !SKIP_DIFF_KEYS.includes(key));

const auditUserUpdate = (
  req: Request,
  action: AuditActionKey,
  id: string,
  before: Record<string, any> | null,
  fields: string[],
  details: (name: string, after?: Record<string, any> | null) => string,
  metadata?: Record<string, unknown>
) => {
  auditLog(req, {
    action,
    target: { kind: "User", id, name: displayName(before) },
    diff: { before, model: User, id, fields },
    // Naam purani copy se: background mein dobara parhe record mein sirf
    // badle hue fields hote hain (naam nahi)
    details: ({ after }) => details(displayName(before) || displayName(after) || "User", after),
    metadata,
  });
};

const createAdmin = catchAsync(async (req: Request, res: Response) => {
  const payload = req.body;
  const data = await AdminService.createAdminToDB(payload);

  auditLog(req, {
    action: "ADMIN_CREATED",
    target: { kind: "User", id: String((data as any)?._id), name: displayName(data as any) },
    details: ({ actorName }) =>
      `${actorName} created admin "${displayName(data as any)}" (${(data as any)?.role})`,
    metadata: { role: (data as any)?.role, email: (data as any)?.email },
  });

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Admin created Successfully",
    data: data,
  });
});

const deleteAdmin = catchAsync(async (req: Request, res: Response) => {
  const payload = req.params.id;
  const deletedRecord = await auditSnapshot(User, payload);
  const data = await AdminService.deleteAdminFromDB(payload);

  auditLog(req, {
    action: "ADMIN_DELETED",
    target: { kind: "User", id: payload, name: displayName(deletedRecord) },
    details: `Admin "${displayName(deletedRecord) || payload}" deleted`,
    metadata: { deletedRecord },
  });
  endSessionsForUser(payload);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Admin Deleted Successfully",
    data: data,
  });
});

const getAdmin = catchAsync(async (req: Request, res: Response) => {
  const data = await AdminService.getAdminFromDB();
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Admin Retrieved Successfully",
    data: data,
  });
});
const updateUserStatus = catchAsync(async (req: Request, res: Response) => {
  const before = await auditSnapshot(User, req.params.id, ["firstName", "lastName", "businessName", "email", "role", "status"]);
  const data = await AdminService.updateUserStatus(
    req.params.id,
    req.body.status
  );

  auditUserUpdate(req, "USER_STATUS_CHANGED", req.params.id, before, ["status"],
    (name) => `${name}: status ${before?.status ?? "-"} to ${req.body.status}`);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "User status updated Successfully",
    data: data,
  });
});

const getAllCustomers = catchAsync(async (req: Request, res: Response) => {
  const data = await AdminCustomerService.getAllCustomers(req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "All customers Retrieved Successfully",
    data: data.allcustomers,
    pagination: data.pagination,
  });
});


//================= customer export ===================//
const exportCustomers = catchAsync(async (req: Request, res: Response) => {
  const buffer = await AdminAnalyticsService.exportCustomers(req.query);

  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader(
    "Content-Disposition",
    "attachment; filename=customers.xlsx"
  );

  res.send(buffer);
});


// near merchants controller
const getNearbyMerchantsController = catchAsync(
  async (req: Request, res: Response) => {

    const user = req.user as JwtPayload;
    const data = await AdminMerchantService.getNearbyMerchants(req.query, user._id);
    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: "Nearby merchants retrieved successfully",
      data: data,

    });

  }
);



const getAllMerchants = catchAsync(async (req: Request, res: Response) => {
  const data = await AdminMerchantService.getAllMerchants(req.query, req.user); 
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "All merchants Retrieved Successfully",
    data: data.allmerchants,
    pagination: data.pagination,
  });
});






const exportMerchants = catchAsync(async (req: Request, res: Response) => {
  const user = req.user as any; // ✅ auth user

  const buffer = await AdminAnalyticsService.exportMerchants(
    req.query,
    user // ✅ pass user
  );

  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );

  res.setHeader(
    "Content-Disposition",
    "attachment; filename=merchants.xlsx"
  );

  res.status(200).send(buffer);
});

// ======== customer crue operations ======== //

//=== singel customer details ===//

const getSingleCustomer = catchAsync(async (req, res) => {
  const data = await AdminCustomerService.getSingleCustomer(req.params.id);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Customer retrieved successfully",
    data: data,
  });
});

//===== update customer ======//
const updateCustomer = catchAsync(async (req, res) => {
  const id = req.params.id;

  // First extract body
  let bodyData: any = req.body;

  // If form-data contains "data" JSON string → parse to real object
  if (bodyData.data) {
    bodyData = JSON.parse(bodyData.data);
  }

  // Now handle uploaded image
  const files = req.files as
    | { [key: string]: Express.Multer.File[] }
    | undefined;

  if (files?.image?.length) {
    bodyData.profile = files.image[0].path;
  }



  const fields = changedKeys(bodyData);
  const before = await auditSnapshot(User, id, [...fields, "firstName", "lastName", "email"]);

  const data = await AdminCustomerService.updateCustomer(id, bodyData);

  auditUserUpdate(req, "CUSTOMER_UPDATED", id, before, fields,
    (name) => `Admin updated ${name}'s info`);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Customer updated successfully",
    data: data,
  });
});

//===== delete customer ======//
const deleteCustomer = catchAsync(async (req, res) => {
  const deletedRecord = await auditSnapshot(User, req.params.id);

  await AdminCustomerService.deleteCustomer(req.params.id);

  auditLog(req, {
    action: "CUSTOMER_DELETED",
    target: { kind: "User", id: req.params.id, name: displayName(deletedRecord) },
    details: `${displayName(deletedRecord) || "Customer"} deleted`,
    metadata: { deletedRecord },
  });
  endSessionsForUser(req.params.id);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Customer deleted successfully",
    data: null,
  });
});

//===== customer status update ======//
const updateCustomerStatus = catchAsync(async (req, res) => {
  const before = await auditSnapshot(User, req.params.id, ["firstName", "lastName", "email", "status"]);

  const data = await AdminCustomerService.updateCustomerStatus(
    req.params.id,
    req.body.status
  );

  auditUserUpdate(req, "CUSTOMER_STATUS_CHANGED", req.params.id, before, ["status"],
    (name) => `${name}: status ${before?.status ?? "-"} to ${req.body.status}`,
    { reason: req.body?.reason });

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Customer status updated successfully",
    data: data,
  });
});


//=== singel merchant details ===//
const getSingleMerchant = catchAsync(async (req, res) => {
  const data = await AdminMerchantService.getSingleMerchant(req.params.id);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant retrieved successfully",
    data: data,
  });
});

//===== update merchant ======//

const updateMerchant = catchAsync(async (req, res) => {
  const id = req.params.id;

  // All JSON data from form-data comes as strings
  // So we need to parse them
  let payload: any = { ...req.body };

  // If data object is string, parse it
  if (payload.data) {
    payload = JSON.parse(payload.data);
  }

  // Handle files
  const files = req.files as
    | { [key: string]: Express.Multer.File[] }
    | undefined;

  if (files?.image && files.image.length > 0) {
    payload.profile = files.image[0].path; // Attach image path to payload
  }

  const fields = changedKeys(payload);
  const before = await auditSnapshot(User, id, [...fields, "businessName", "firstName", "lastName", "email", "role"]);

  const data = await AdminMerchantService.updateMerchant(id, payload);

  auditUserUpdate(req, "MERCHANT_UPDATED", id, before, fields,
    (name) => `Admin updated ${name} details`);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant updated successfully",
    data: data,
  });
});

//===== delete merchant ======//
const deleteMerchant = catchAsync(async (req, res) => {
  await AdminMerchantService.deleteMerchant(req.params.id);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant deleted successfully",
  });
});

//===== merchant status update ======//

const updateMerchantStatus = catchAsync(async (req, res) => {
  const before = await auditSnapshot(User, req.params.id, ["businessName", "firstName", "lastName", "email", "role", "status"]);

  const data = await AdminMerchantService.updateMerchantStatus(
    req.params.id,
    req.body.status
  );

  auditUserUpdate(req, "MERCHANT_STATUS_CHANGED", req.params.id, before, ["status"],
    (name) => `${name}: status ${before?.status ?? "-"} to ${req.body.status}`,
    { reason: req.body?.reason });

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant status updated successfully",
    data: data,
  });
});


const updateMerchantApproveStatus = catchAsync(async (req, res) => {
  const user = req.user as JwtPayload
  const before = await auditSnapshot(User, req.params.id, ["businessName", "firstName", "lastName", "email", "role", "approveStatus"]);

  const data = await AdminMerchantService.updateMerchantApproveStatus(
    req.params.id,
    req.body.approveStatus,
    user._id
  );

  const approveStatus = req.body.approveStatus;
  if (approveStatus === "approved" || approveStatus === "rejected") {
    auditUserUpdate(req, approveStatus === "approved" ? "MERCHANT_APPROVED" : "MERCHANT_REJECTED",
      req.params.id, before, ["approveStatus"],
      (name) => `${name} ${approveStatus}`,
      { reason: req.body?.reason });
  }

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant approve status updated successfully",
    data: data,
  });
});



const getCustomerSellDetails = catchAsync(async (req: Request, res: Response) => {
  const { userId } = req.params;

  const data = await AdminCustomerService.getCustomerSellDetails(userId, req.query);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Customer sell list retrieved successfully",
    data: data.data,
    pagination: data.pagination,
  });
});


const getMerchantCustomerStats = catchAsync(async (req: Request, res: Response) => {
  const { merchantId } = req.params;

  const data = await AdminMerchantService.getMerchantCustomerStats(
    merchantId,
    req.query
  );

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchant customer stats retrieved successfully",
    data: data.data,
    pagination: data.pagination,
  });
});



export const AdminController = {
  deleteAdmin,
  createAdmin,
  getAdmin,
  updateUserStatus,
  getAllCustomers,
  exportCustomers,
  getAllMerchants,

  getSingleCustomer,
  updateCustomer,
  deleteCustomer,
  updateCustomerStatus,

  getSingleMerchant,
  updateMerchant,
  deleteMerchant,
  updateMerchantStatus,
  updateMerchantApproveStatus,
  exportMerchants,


  getNearbyMerchantsController,

  getCustomerSellDetails,
  getMerchantCustomerStats
};
