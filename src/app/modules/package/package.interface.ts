import { Model, Types } from "mongoose";
import { PackageDuration } from "./package.constant";

export type IPackage = {
    title: string;
    description: string;
    price: number;
    duration: PackageDuration;
    paymentType: 'Monthly' | 'Yearly';
    isFreeTrial?: boolean;
    features: string[];
    productId: string;
    priceId: string;
    loginLimit: number;
    paymentLink?: string;
    status?: 'Active' | 'Delete';
    payoutAccountId?: string;
    admin: Types.ObjectId;
    priceIdWithPoints?: Record<string, string>;
 // NEW
    
};

export type PackageModel = Model<IPackage, Record<string, unknown>>;
