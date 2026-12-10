import { Request, Response } from "express";
import catchAsync from "../../../shared/catchAsync";
import sendResponse from "../../../shared/sendResponse";
import { StatusCodes } from "http-status-codes";
import { NotificationService } from "./notification.service";
import { JwtPayload } from "jsonwebtoken";

const baseUrlOf = (req: Request) => `${req.protocol}://${req.get("host")}`;

const getMyNotification = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.getUserNotificationFromDB(
    req.user as JwtPayload,
    req.query,
    baseUrlOf(req)
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification fetched successfully",
    data: data.data,
    pagination: data.pagination,
  });
});

// Read all. Response stays `data: true`: older app versions check exactly that.
const readMyNotifications = catchAsync(async (req: Request, res: Response) => {
  await NotificationService.readUserNotificationToDB(req.user as JwtPayload);

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification read successfully",
    data: true,
  });
});

const readSingleNotification = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.readSingleNotificationToDB(
    req.user as JwtPayload,
    req.params.id
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification marked as read",
    data,
  });
});

const deleteSingleNotification = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.deleteSingleNotificationToDB(
    req.user as JwtPayload,
    req.params.id
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification deleted successfully",
    data,
  });
});

const deleteAllNotifications = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.deleteAllNotificationsToDB(
    req.user as JwtPayload
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "All notifications deleted successfully",
    data,
  });
});

const sendTestNotification = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.sendTestNotification(
    req.user as JwtPayload
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification sent successfully",
    data: data,
  });
});

const sendSalesRepActiveTestNotification = catchAsync(async (req: Request, res: Response) => {
  const data = await NotificationService.sendSalesRepActiveTestNotification(
    req.user as JwtPayload
  );

  sendResponse(res, {
    success: true,
    statusCode: StatusCodes.OK,
    message: "Notification sent successfully",
    data: data,
  });
});

const getUnreadNotificationCount = catchAsync(
  async (req: Request, res: Response) => {
    const count = await NotificationService.getUnreadNotificationCountFromDB(
      req.user as JwtPayload
    );

    sendResponse(res, {
      success: true,
      statusCode: StatusCodes.OK,
      message: "Unread notification count fetched successfully",
      data: {
        unreadCount: count,
      },
    });
  }
);

export const NotificationController = {
  getMyNotification,
  readMyNotifications,
  readSingleNotification,
  deleteSingleNotification,
  deleteAllNotifications,
  sendTestNotification,
  sendSalesRepActiveTestNotification,
  getUnreadNotificationCount,
};
