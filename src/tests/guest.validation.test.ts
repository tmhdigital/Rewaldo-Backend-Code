import {
  guestContactValidation,
  guestIdParamValidation,
} from "../app/modules/guest/guest.validation";

const contact = (body: Record<string, unknown>) =>
  guestContactValidation.safeParse({ body });

describe("Guest validation", () => {
  it("accepts a valid guest contact message", () => {
    expect(
      contact({
        name: "Ali Khan",
        email: "ali.khan@example.com",
        subject: "Question",
        message: "Hello",
      }).success
    ).toBe(true);
  });

  it("rejects a contact message without a valid name or email", () => {
    expect(contact({ name: "A", email: "a@b.co", subject: "x" }).success).toBe(false);
    expect(contact({ name: "Ali", email: "not-an-email", subject: "x" }).success).toBe(false);
    expect(contact({ name: "Ali", email: "a@b.co", subject: "" }).success).toBe(false);
  });

  it("rejects unknown contact fields", () => {
    expect(
      contact({ name: "Ali", email: "a@b.co", subject: "x", userId: "abc" }).success
    ).toBe(false);
  });

  it("checks the id format", () => {
    expect(guestIdParamValidation.safeParse({ params: { id: "64b000000000000000000000" } }).success).toBe(true);
    expect(guestIdParamValidation.safeParse({ params: { id: "1;drop" } }).success).toBe(false);
  });
});
