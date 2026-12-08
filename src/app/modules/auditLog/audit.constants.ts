// Audit log ki categories, actions aur severity ek jagah. Har naya log
// yahan se action key leta hai, taake label, category aur severity har jagah
// ek jaisi rahein.

export enum AUDIT_CATEGORY {
  LOGIN = "Login",
  SIGNUP = "Signup",
  PASSWORD = "Password & Security",
  PROFILE = "Profile & Account",
  CUSTOMER_ACTIVITY = "Customer Activity",
  PROMOTION = "Promotion",
  TIER = "Tier",
  STAFF = "Merchant Staff",
  MEMBERSHIP = "Membership",
  ADMIN = "Admin",
  MERCHANT = "Merchant",
  CUSTOMER = "Customer",
  APP_SETTINGS = "App Settings",
  SALES_REP = "Sales Rep",
}

export enum AUDIT_STATUS {
  SUCCESS = "Success",
  FAILED = "Failed",
}

export enum AUDIT_SEVERITY {
  INFO = "Info",
  WARNING = "Warning",
  CRITICAL = "Critical",
}

type ActionDef = {
  label: string;
  category: AUDIT_CATEGORY;
  severity: AUDIT_SEVERITY;
};

const def = (
  label: string,
  category: AUDIT_CATEGORY,
  severity: AUDIT_SEVERITY = AUDIT_SEVERITY.INFO
): ActionDef => ({ label, category, severity });

const { WARNING, CRITICAL } = AUDIT_SEVERITY;
const C = AUDIT_CATEGORY;

// Key DB ke `actionType` mein jati hai. CREATE_TIER / UPDATE_TIER /
// DELETE_TIER aur UPDATE_APP_VERSION purane naam hain: tier history screens
// inhi naamon se filter karti hain, is liye badle nahi.
export const AUDIT_ACTIONS = {
  // 1. Login
  LOGIN_SUCCESS: def("Login", C.LOGIN),
  GOOGLE_LOGIN: def("Google Login", C.LOGIN),
  APPLE_LOGIN: def("Apple Login", C.LOGIN),
  LOGIN_BLOCKED: def("Login Failed: account blocked", C.LOGIN, WARNING),

  // 2. Signup
  CUSTOMER_SIGNUP: def("Customer Signup", C.SIGNUP),
  MERCHANT_SIGNUP: def("Merchant Signup", C.SIGNUP),
  REFERRAL_APPLIED: def("Referral Applied", C.SIGNUP),

  // 3. Password
  FORGOT_PASSWORD: def("Forgot Password Request", C.PASSWORD),
  PASSWORD_RESET: def("Password Reset", C.PASSWORD),
  PASSWORD_CHANGED: def("Password Changed", C.PASSWORD),

  // 4. Profile and account
  PROFILE_UPDATED: def("Profile Updated", C.PROFILE),
  BUSINESS_PROFILE_UPDATED: def("Business Profile Updated", C.PROFILE),
  DELETE_ACCOUNT_OTP: def("Delete Account OTP", C.PROFILE),
  ACCOUNT_DELETED: def("Account Deleted (self)", C.PROFILE, CRITICAL),

  // 5. Customer activity
  TIER_DOWNGRADED: def("Tier Downgraded", C.CUSTOMER_ACTIVITY),

  // 6. Merchant actions
  PROMOTION_CREATED: def("Promotion Created", C.PROMOTION),
  PROMOTION_UPDATED: def("Promotion Updated", C.PROMOTION),
  PROMOTION_DELETED: def("Promotion Deleted", C.PROMOTION, CRITICAL),
  CREATE_TIER: def("Tier Created", C.TIER),
  UPDATE_TIER: def("Tier Updated", C.TIER),
  DELETE_TIER: def("Tier Deleted", C.TIER, CRITICAL),
  STAFF_ROLE_CREATED: def("Staff Role Created", C.STAFF),
  STAFF_ROLE_UPDATED: def("Staff Role Updated", C.STAFF),

  // 7. Memberships
  MEMBERSHIP_STARTED: def("Membership Started", C.MEMBERSHIP),
  MEMBERSHIP_EXPIRED: def("Membership Expired", C.MEMBERSHIP),

  // 8. Admin actions
  ADMIN_CREATED: def("Admin Created", C.ADMIN),
  ADMIN_UPDATED: def("Admin Updated", C.ADMIN),
  ADMIN_DELETED: def("Admin Deleted", C.ADMIN, CRITICAL),
  ADMIN_ROLE_CHANGED: def("Admin Role Changed", C.ADMIN, WARNING),
  ADMIN_STATUS_CHANGED: def("Admin Status Changed", C.ADMIN, WARNING),
  MERCHANT_APPROVED: def("Merchant Approved", C.MERCHANT),
  MERCHANT_REJECTED: def("Merchant Rejected", C.MERCHANT, WARNING),
  MERCHANT_CREATED: def("Merchant Created by Admin", C.MERCHANT),
  MERCHANT_UPDATED: def("Merchant Profile Updated by Admin", C.MERCHANT),
  MERCHANT_STATUS_CHANGED: def("Merchant Status Changed", C.MERCHANT, WARNING),
  CUSTOMER_UPDATED: def("Customer Updated by Admin", C.CUSTOMER),
  CUSTOMER_STATUS_CHANGED: def("Customer Status Updated by Admin", C.CUSTOMER, WARNING),
  CUSTOMER_DELETED: def("Customer Deleted by Admin", C.CUSTOMER, CRITICAL),
  USER_STATUS_CHANGED: def("User Status Updated by Admin", C.ADMIN, WARNING),
  MEMBERSHIP_PACKAGE_CREATED: def("Membership Package Created", C.MEMBERSHIP),
  MEMBERSHIP_PACKAGE_UPDATED: def("Membership Package Updated", C.MEMBERSHIP),
  MEMBERSHIP_PACKAGE_TOGGLED: def("Membership Package Turned On/Off", C.MEMBERSHIP, WARNING),
  UPDATE_APP_VERSION: def("App Version Updated", C.APP_SETTINGS),
  ROLE_CREATED: def("Role Created", C.ADMIN),

  // 9. Sales reps
  SALES_REP_ACKNOWLEDGED: def("Sales Rep Acknowledged Client", C.SALES_REP),
  SALES_REP_ACTIVATED: def("Sales Rep Activated", C.SALES_REP),
  SALES_REP_DEACTIVATED: def("Sales Rep Deactivated", C.SALES_REP, WARNING),
} as const;

export type AuditActionKey = keyof typeof AUDIT_ACTIONS;

// Admin screen par sirf itne purane logs dikhte hain. DB se kuch delete
// nahi hota, sirf list aur detail API is se purane logs nahi bhejti.
export const AUDIT_VISIBLE_MONTHS = 6;

// Is se zyada der koi activity na ho to session "expired" mark hota hai.
// Refresh token 30 din chalta hai, us ke baad session waise bhi khatam.
export const SESSION_INACTIVE_DAYS = 30;

// Ye keys kabhi log mein save nahi hoti (changes / metadata dono se hatti hain).
export const SENSITIVE_KEY_PATTERN =
  /pass(word)?|otp|onetimecode|token|secret|authentication|sessionid|fcm|apikey|privatekey/i;

// Ye keys mask hoti hain: +92300xxxx123
export const MASK_KEY_PATTERN = /phone|mobile|cardnumber|cnic/i;
