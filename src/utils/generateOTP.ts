import { randomInt } from "crypto";

// 6-digit OTP. crypto.randomInt is cryptographically secure (Math.random is not).
const generateOTP = () => {
  return randomInt(100000, 1000000);
};

export default generateOTP;
