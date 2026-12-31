import { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { GuestService } from "./guest.service";

const getMerchants = catchAsync(async (req: Request, res: Response) => {
  const result = await GuestService.getMerchants(req.query);
  res.status(StatusCodes.OK).json({
    success: true,
    message: "Merchants retrieved successfully",
    sortedBy: result.sortedBy,
    pagination: result.pagination,
    data: result.data,
  });
});

const getPopularMerchants = catchAsync(async (_req: Request, res: Response) => {
  const data = await GuestService.getPopularMerchants();
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Popular merchants fetched successfully",
    data,
  });
});

const getMerchantDetails = catchAsync(async (req: Request, res: Response) => {
  const data = await GuestService.getMerchantDetails(req.params.id);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Merchants details fetched successfully",
    data,
  });
});

const getPromotions = catchAsync(async (req: Request, res: Response) => {
  const data = await GuestService.getPromotions(req.query);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Promotions fetched successfully",
    data,
  });
});

const getPromotionsByCategory = catchAsync(async (req: Request, res: Response) => {
  // ?categoryName=&page=&limit= (20 per page by default, 50 max)
  const result = await GuestService.getPromotionsByCategory(req.query);
  res.status(StatusCodes.OK).json({
    success: true,
    message: "Promotions fetched successfully",
    pagination: result.pagination,
    data: result.data,
  });
});

const getPromotionById = catchAsync(async (req: Request, res: Response) => {
  const data = await GuestService.getPromotionById(req.params.id);
  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Promotion fetched successfully",
    data,
  });
});

const createContact = catchAsync(async (req: Request, res: Response) => {
  const { name, email, subject, message } = req.body;
  const data = await GuestService.createContact({ name, email, subject, message });
  sendResponse(res, {
    statusCode: StatusCodes.CREATED,
    success: true,
    message: "Contact message submitted successfully",
    data,
  });
});

const createFeedback = catchAsync(async (req: Request, res: Response) => {
  const data = await GuestService.createFeedback(req.body);
  sendResponse(res, {
    statusCode: StatusCodes.CREATED,
    success: true,
    message: "Thank you! Your feedback has been submitted",
    data,
  });
});

export const GuestController = {
  getMerchants,
  getPopularMerchants,
  getMerchantDetails,
  getPromotions,
  getPromotionsByCategory,
  getPromotionById,
  createContact,
  createFeedback,
};
