import { guestIdParamValidation } from "../app/modules/guest/guest.validation";

describe("Guest validation", () => {
  it("checks the id format", () => {
    expect(guestIdParamValidation.safeParse({ params: { id: "64b000000000000000000000" } }).success).toBe(true);
    expect(guestIdParamValidation.safeParse({ params: { id: "1;drop" } }).success).toBe(false);
  });
});
