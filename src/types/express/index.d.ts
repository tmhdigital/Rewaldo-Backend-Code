export {};

declare global {
  namespace Express {
    interface Request {
      user?: {
        _id: string;
        role: string;
        email: string;
      };
      // requestContext middleware set karta hai (audit logs ke liye)
      requestId?: string;
    }
  }
}
