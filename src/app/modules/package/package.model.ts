import { model, Schema } from "mongoose";
import { IPackage, PackageModel } from "./package.interface";
import { PACKAGE_DURATIONS } from "./package.constant";
import { logger } from "../../../shared/logger";

const packageSchema = new Schema<IPackage, PackageModel>({
    title: { type: String, required: true },
    description: { type: String, required: true },
    price: { type: Number, required: true },
    duration: { type: String, enum: PACKAGE_DURATIONS, required: true },
    paymentType: { type: String, enum: ['Monthly', 'Yearly'], required: false },
    features: [{ type: String, required: true }],
    productId: { type: String, required: true },
    priceId: { type: String, required: true },
    loginLimit: { type: Number, required: true },
    status: { type: String, enum: ['Active', 'Delete'], default: 'Active' },
    payoutAccountId: { type: String },
    admin: { type: Schema.Types.ObjectId, ref: "User", required: true },
    isFreeTrial: { type: Boolean, default: false },
    priceIdWithPoints: {
    type: Map,
    of: String,
    default: new Map(),
    } // <-- UPDATED
}, { timestamps: true });

/**
 * One ACTIVE plan per duration per admin, enforced by the database so two
 * simultaneous "create plan" requests cannot both succeed (the findOne check
 * in the service alone has a race window). Inactive/deleted plans are not
 * counted. If live data already holds duplicate active plans, MongoDB cannot
 * build this index: the error is logged below and the service-level check
 * keeps working as before until the duplicates are cleaned up.
 */
packageSchema.index(
    { admin: 1, duration: 1 },
    {
        unique: true,
        partialFilterExpression: { status: "Active" },
        name: "uniq_active_plan_per_duration",
    }
);

export const Package = model<IPackage, PackageModel>("Package", packageSchema);

Package.on("index", (error?: Error) => {
    if (error) {
        logger.error(
            "[Package] Could not build index uniq_active_plan_per_duration — " +
            "there are probably duplicate ACTIVE plans with the same duration. " +
            "Deactivate the duplicates and restart.",
            error
        );
    }
});
