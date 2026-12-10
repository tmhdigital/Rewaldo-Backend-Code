import { Model, Types } from "mongoose";
import { NotificationSource, NotificationType } from "./notification.model";

/** The notification content, saved once per send. */
export interface INotification {
  _id?: Types.ObjectId;
  title: string;
  body: string;
  type: NotificationType;
  attachments?: string[];
  metadata?: Record<string, unknown>;
  source?: NotificationSource;
  createdBy?: Types.ObjectId;
  recipientCount?: number;
  pushSuccessCount?: number;
  pushFailureCount?: number;
  audience?: Record<string, unknown>;
  createdAt?: Date;
  updatedAt?: Date;
}

/** One recipient's copy state: read / deleted. */
export interface IUserNotification {
  _id?: Types.ObjectId;
  userId: Types.ObjectId;
  notificationId: Types.ObjectId;
  isRead: boolean;
  readAt?: Date | null;
  deletedAt?: Date | null;
  legacyId?: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

export type NotificationModel = Model<INotification>;
export type UserNotificationModel = Model<IUserNotification>;
