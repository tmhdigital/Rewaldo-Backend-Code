// src/modules/role/role.controller.ts
import { Request, Response } from "express";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { StatusCodes } from "http-status-codes";
import { RoleService } from "./role.service";
import { auditLog } from "../auditLog/audit.helper";

export const RoleController = {
  createRole: catchAsync(async (req: Request, res: Response) => {
    const data = await RoleService.createRole(req.body);

    const role: any = data;
    auditLog(req, {
      action: "ROLE_CREATED",
      target: { kind: "Role", id: String(role?._id), name: role?.name },
      details: `New role "${role?.name ?? ""}" created`,
      metadata: { role },
    });
    sendResponse(res, {
      statusCode: StatusCodes.CREATED,
      success: true,
      message: "Role created successfully",
      data: data,
    });
  }),

  getRoles: catchAsync(async (_req: Request, res: Response) => {
    const data = await RoleService.getRoles();
    sendResponse(res, {
      statusCode: StatusCodes.OK,
      success: true,
      message: "Roles fetched successfully",
      data: data,
    });
  }),
};
