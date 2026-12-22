import { z } from "zod";
import {
  FEEDBACK_CATEGORY,
  FEEDBACK_PLATFORM,
} from "../appFeedback/appFeedback.interface";

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");

export const guestIdParamValidation = z.object({
  params: z.object({ id: objectId }),
});

const guestName = z
  .string({ required_error: "Full name is required" })
  .trim()
  .min(2, "Full name is too short")
  .max(50, "Full name is too long");

const guestEmail = z
  .string({ required_error: "Email is required" })
  .trim()
  .email("Enter a valid email")
  .max(100);

export const guestContactValidation = z.object({
  body: z
    .object({
      name: guestName,
      email: guestEmail,
      subject: z.string().trim().min(1, "Subject is required").max(150),
      message: z.string().trim().max(2000).optional(),
    })
    .strict(),
});

export const guestFeedbackValidation = z.object({
  body: z
    .object({
      guestName,
      guestEmail,
      rating: z.number().int().min(1).max(5),
      category: z.nativeEnum(FEEDBACK_CATEGORY),
      comment: z.string().trim().max(1000).optional(),
      appVersion: z.string().trim().max(30).optional(),
      platform: z.nativeEnum(FEEDBACK_PLATFORM).optional(),
      deviceModel: z.string().trim().max(100).optional(),
    })
    .strict()
    .refine(
      (b) => b.category !== FEEDBACK_CATEGORY.BUG || !!b.comment?.length,
      { message: "Please describe the problem", path: ["comment"] }
    ),
});
