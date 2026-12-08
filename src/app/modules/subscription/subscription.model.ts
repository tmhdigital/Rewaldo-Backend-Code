import { model, Schema } from "mongoose";
import { ISubscription, SubscriptionModel } from "./subscription.interface";
import { auditMembershipExpired, auditMembershipStarted } from "../auditLog/audit.membership";


const subscriptionSchema = new Schema<ISubscription, SubscriptionModel>(
  {
    customerId: {
      type: String,
      required: function (this: any) {
    
        return this.source === "online" || this.source === "salesRep";
      },
    },
    price: {
      type: Number,
      required: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    package: {
      type: Schema.Types.ObjectId,
      ref: "Package",
      required: true,
    },
    trxId: {
      type: String,
      required: function (this: any) {
        return this.price > 0;
      },
    },
    subscriptionId: { type: String, unique: true, required: true },
    currentPeriodStart: {
      type: Date,
      required: true,
    },
    currentPeriodEnd: {
      type: Date,
      required: true,
    },
    remaining: {
      type: Number,
      required: true,
    },
    status: {
      type: String,
      enum: ["expired", "active", "cancel"],
      default: "active",
      required: true,
    },
    source: {
      type: String,
      enum: ["online", "salesRep", "free", "manual", "kuickpay"], // ✅ kuickpay added
      default: "online",
    },
  },
  {
    timestamps: true,
  }
);

// User dashboard / history query
subscriptionSchema.index({ user: 1, status: 1 });

// Cron job (EXPIRY CHECK - MOST IMPORTANT)
subscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

// Audit log: naya membership save hua (free, Stripe, KuickPay, sales rep sab
// isi se guzarte hain). Save ke baad chalta hai aur kabhi throw nahi karta.
subscriptionSchema.pre("save", function (next) {
  this.$locals.auditIsNew = this.isNew;
  next();
});
subscriptionSchema.post("save", function (doc) {
  if (doc.$locals?.auditIsNew && doc.status === "active") {
    auditMembershipStarted(doc as any);
  }
});

// Audit log: cron ke bahar expire (Stripe webhook, subscription details ka
// Stripe check) findOneAndUpdate / findByIdAndUpdate se hota hai. Log sirf
// tab jab status sach mein active se expired hua; wahi record dobara
// "expired" set ho to log nahi. Cron ka bulkWrite yahan nahi aata, wo khud
// log karta hai. Ye hooks kabhi throw nahi karte.
subscriptionSchema.pre("findOneAndUpdate", async function () {
  try {
    const update: any = this.getUpdate();
    const status = update?.status ?? update?.$set?.status;
    if (status !== "expired") return;
    const current: any = await this.model
      .findOne(this.getFilter())
      .select("status user package currentPeriodEnd")
      .lean();
    if (current && current.status !== "expired") {
      (this as any)._auditExpiring = current;
    }
  } catch {
    // audit kabhi update ko nahi rokta
  }
});
subscriptionSchema.post("findOneAndUpdate", function () {
  const sub = (this as any)._auditExpiring;
  if (sub) auditMembershipExpired(sub);
});




export const Subscription = model<ISubscription, SubscriptionModel>("Subscription", subscriptionSchema)