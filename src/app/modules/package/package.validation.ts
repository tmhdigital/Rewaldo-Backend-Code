import { z } from 'zod';
import { PACKAGE_DURATIONS } from './package.constant';

const priceSchema = z.union([z.string(), z.number()])
    .transform(val => typeof val === 'string' ? parseFloat(val) : val)
    .refine(val => !isNaN(val), { message: "Price must be a valid number" })
    .refine(val => val >= 0, { message: "Price cannot be negative" });

// zod does not allow required_error together with a custom errorMap, so the
// "missing" case is handled inside the map.
const durationSchema = z.enum(PACKAGE_DURATIONS, {
    errorMap: (issue, ctx) => ({
        message:
            issue.code === "invalid_type" && ctx.data === undefined
                ? "Duration is required"
                : `Duration must be one of: ${PACKAGE_DURATIONS.join(", ")}`,
    }),
});

const createPackageZodSchema = z.object({
    body: z.object({
        title: z.string({ required_error: "Title is required" }),
        description: z.string({ required_error: "Description is required" }),
        price: priceSchema,
        duration: durationSchema,
        // paymentType: z.enum(["Monthly", "Yearly"], { required_error: "Payment type is required" }),
        features: z.array(z.string(), { required_error: "Features are required" }),
        loginLimit: z.number({ required_error: "Login limit is required" }).min(1),
        credit: z.number({ required_error: "Credit is required" }).min(0),
    })
});

/**
 * Edit plan. Every field is optional (only what changed is sent), but a
 * field that IS sent must have a valid value. Before this, a PATCH could
 * store any duration string, and every purchase of that plan would then fail
 * in calculateEndDate. Unknown keys are not rejected, so the admin
 * dashboard's existing edit request keeps working unchanged.
 */
const updatePackageZodSchema = z.object({
    body: z.object({
        title: z.string().trim().min(1, "Title cannot be empty").optional(),
        description: z.string().optional(),
        price: priceSchema.optional(),
        duration: durationSchema.optional(),
        paymentType: z.enum(["Monthly", "Yearly"]).optional(),
        features: z.array(z.string()).optional(),
        loginLimit: z.number().min(1).optional(),
        credit: z.number().min(0).optional(),
    })
});

export const PackageValidation = { createPackageZodSchema, updatePackageZodSchema };
