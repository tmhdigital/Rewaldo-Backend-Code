import { Request, Response } from "express";
import { StatusCodes } from "http-status-codes";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { COUNTRY_CITIES } from "../../../utils/city";

// Public: signup se pehle bhi chahiye, is liye login nahi mangta.
// Response: { Pakistan: ["Abbottabad", ...] }
const getCities = catchAsync(async (_req: Request, res: Response) => {
  // List sirf deploy par badalti hai; 1 ghanta cache theek hai.
  res.setHeader("Cache-Control", "public, max-age=3600");

  sendResponse(res, {
    statusCode: StatusCodes.OK,
    success: true,
    message: "Cities fetched successfully",
    data: COUNTRY_CITIES,
  });
});

export const LocationController = { getCities };
