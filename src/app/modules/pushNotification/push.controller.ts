import { Request, Response } from "express";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { PushService, trustedPushImage } from "./push.service";

import { StatusCodes } from "http-status-codes";
import { getSingleFileUrl } from "../../../shared/getFilePath";
import ApiError from "../../../errors/ApiErrors";
import { merchantOwnerId } from "../../../shared/merchantOwner";
import {
  adminPushSchema,
  merchantPushSchema,
  parsePushInput,
} from "./push.validation";

const sendNotificationToAll = catchAsync(async (req, res) => {
  // Sent as form data when there is an image (fields arrive as text)
  const input = parsePushInput(adminPushSchema, req.body);
  const image = getSingleFileUrl(req.files, "image");

  const data = await PushService.sendNotificationToAllUsers(
    { ...input, image },
    (req.user as any)?._id
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification sent successfully",
    data: data,
  });
});

// Admin → history of sent admin pushes
const getAdminPushHistory = catchAsync(async (req: Request, res: Response) => {
  const result = await PushService.getAdminPushHistory(req.query);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Push history fetched successfully",
    data: result.data,
    pagination: result.pagination,
  });
});

/** The merchant form sends its fields as JSON text in "data" (form-data). */
const readMerchantPayload = (body: any): unknown => {
  const raw = body?.data;
  if (raw === undefined || raw === null || raw === "") return body ?? {};
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(StatusCodes.BAD_REQUEST, "data must be valid JSON");
  }
};

const sendMerchantPromotion = catchAsync(async (req: Request, res: Response) => {
  const sender = req.user as any;
  // The owner's id, also when a staff member (Admin) sends: the customers,
  // segments and the duplicate check all belong to the owner.
  const merchantId = merchantOwnerId(sender);
  if (!merchantId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      "This account is not linked to a merchant"
    );
  }

  // Validated: types, lengths, segment list; unknown fields (and any "$"
  // operator objects) are dropped.
  const payloadData = parsePushInput(merchantPushSchema, readMerchantPayload(req.body));

  // Image: uploaded file overrides a link; a link is only accepted when it
  // points to our own uploads (Spaces CDN).
  const image =
    getSingleFileUrl(req.files, "image") ?? trustedPushImage(payloadData.image);

  // FRONTEND LAT/LNG
  let merchantLocation = null;
  if (payloadData.lat !== undefined && payloadData.lng !== undefined) {
    merchantLocation = {
      type: "Point",
      coordinates: [payloadData.lng, payloadData.lat],
    };
  }

  const payload = {
    title: payloadData.title || "Promotion",
    message: payloadData.message,
    image,
    target: { type: "points" },
    filters: {
      minPoints: payloadData.minPoints ?? 0,
      segment: payloadData.segment ?? "all_customer",
      // 0 / missing = no radius limit (same as before)
      radius: payloadData.radius ? payloadData.radius : Infinity,
      merchantLocation,
    },
    state: payloadData.state,
    country: payloadData.country,
    city: payloadData.city,
    tier: payloadData.tier,
    subscriptionType: payloadData.subscriptionType,
  };

  const data = await PushService.sendMerchantPromotion(
    payload,
    merchantId,
    String(sender._id)
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Promotion notification sent successfully",
    data: data,
  });
});

export const PushController = {
  sendNotificationToAll,
  getAdminPushHistory,
  sendMerchantPromotion,
};
