import { Types } from "mongoose";

export interface IContactUs {
  name: string;
  email: string;
  subject: string;
  message?: string; // optional
  // Guest mode: true = sent without an account (name/email not verified)
  isGuest?: boolean;
  // Member who sent it (members only)
  userId?: Types.ObjectId | string;
  createdAt?: Date;
  updatedAt?: Date;
}
