import crypto from "crypto";
import { NextFunction, Request, Response } from "express";

// Har request ko ek requestId deta hai, taake ek request ke saare audit logs
// DB mein jode ja saken. Request ya response mein kuch nahi badalta.
const VALID_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

const requestContext = (req: Request, _res: Response, next: NextFunction) => {
  const incoming = req.headers["x-request-id"];
  req.requestId =
    typeof incoming === "string" && VALID_REQUEST_ID.test(incoming)
      ? incoming
      : crypto.randomUUID();
  next();
};

export default requestContext;
