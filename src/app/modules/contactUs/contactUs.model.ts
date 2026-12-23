import mongoose, { Schema, Document } from "mongoose";
import { IContactUs } from "./contactUs.interface";


export interface IContactUsDocument extends IContactUs, Document {}

const contactUsSchema = new Schema<IContactUsDocument>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true },
    subject: { type: String, required: true, trim: true },
    message: { type: String, trim: true },
    // Guest mode: sent without an account, so name/email are NOT verified.
    // Older messages have no value: they all came from logged-in members.
    isGuest: { type: Boolean, default: false },
    userId: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

export const ContactUs = mongoose.model<IContactUsDocument>("ContactUs", contactUsSchema);
