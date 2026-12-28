import { z } from "zod";

const objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id");

export const guestIdParamValidation = z.object({
  params: z.object({ id: objectId }),
});
