import { Request, Response } from "express";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { StatusCodes } from "http-status-codes";
import { SalesRepService } from "./salesRep.service";
import { JwtPayload } from "jsonwebtoken";
import { auditLog, auditSnapshot, displayName } from "../auditLog/audit.helper";
import { SalesRep } from "./salesRep.model";
import { User } from "../user/user.model";

const createSalesRepData = catchAsync(async (req: Request, res: Response) => {
  const user = req.user as JwtPayload;
  await SalesRepService.createSalesRepData(user, req.body.packageId);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Sales repo data created successfully",
  });
});
const getSalesRepData = catchAsync(async (req: Request, res: Response) => {
  const data = await SalesRepService.getSalesRepData(req.query);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Sales repo data retrieved successfully",
    data: data.salesRep,
    pagination: data.pagination,
  });
});

// Sales rep ke audit logs. Client (merchant) ka naam background mein
// dhundte hain, request ka waqt nahi badalta.
const SALES_REP_AUDIT_FIELDS = ["acknowledged", "acknowledgeDate", "salesRepName", "subscriptionStatus"];

const auditSalesRep = (
  req: Request,
  action: "SALES_REP_ACKNOWLEDGED" | "SALES_REP_ACTIVATED" | "SALES_REP_DEACTIVATED",
  id: string,
  before: Record<string, any> | null,
  message: (client: string, repName: string) => string
) => {
  setImmediate(async () => {
    try {
      const entry: any = await SalesRep.findById(id).select("customerId salesRepName").lean();
      const client: any = entry?.customerId
        ? await User.findById(entry.customerId).select("firstName lastName businessName role email").lean()
        : null;
      const clientName = displayName(client) || "client";
      auditLog(req, {
        action,
        target: { kind: "SalesRep", id, name: clientName },
        diff: { before, model: SalesRep, id, fields: SALES_REP_AUDIT_FIELDS },
        details: message(clientName, entry?.salesRepName || before?.salesRepName || "Sales rep"),
      });
    } catch {
      // audit kabhi request ko affect nahi karta
    }
  });
};

const updateUserAcknowledgeStatus = catchAsync(
  async (req: Request, res: Response) => {
    const user = req.user as JwtPayload;
    const before = await auditSnapshot(SalesRep, req.params.id, SALES_REP_AUDIT_FIELDS);
    await SalesRepService.updateUserAcknowledgeStatus(req.params.id, user._id);

    auditSalesRep(req, "SALES_REP_ACKNOWLEDGED", req.params.id, before,
      (client, rep) => `${rep} acknowledged client "${client}"`);

    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: "Acknowledge status updated successfully",
    });
  }
);
const generateToken = catchAsync(async (req: Request, res: Response) => {

  const data = await SalesRepService.generateToken(req.params.id);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Token generated successfully",
    data: data,
  });
});

const validateToken = catchAsync(async (req: Request, res: Response) => {
  const user = req.user as JwtPayload;
  await SalesRepService.validateToken(user._id, req.body.token);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Token validated  successfully",
  });
});



const activateAccount = catchAsync(async (req: Request, res: Response) => {
  const before = await auditSnapshot(SalesRep, req.params.id, SALES_REP_AUDIT_FIELDS);
  await SalesRepService.activateAccount(req.params.id);

  auditSalesRep(req, "SALES_REP_ACTIVATED", req.params.id, before,
    (client) => `${client}'s account activated (sales rep entry)`);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Account activated successfully",
  });
});



const deactivateAccount = catchAsync(async (req: Request, res: Response) => {
  const before = await auditSnapshot(SalesRep, req.params.id, SALES_REP_AUDIT_FIELDS);
  await SalesRepService.deactivateAccount(req.params.id);

  auditSalesRep(req, "SALES_REP_DEACTIVATED", req.params.id, before,
    (client) => `${client}'s account deactivated (sales rep entry)`);

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Account deactivated successfully",
  });
});
export const SalesRepController = {
  createSalesRepData,
  getSalesRepData,
  updateUserAcknowledgeStatus,
  generateToken,
  validateToken,
  activateAccount,
  deactivateAccount
};
