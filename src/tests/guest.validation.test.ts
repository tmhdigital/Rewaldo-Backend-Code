import {
  guestContactValidation,
  guestFeedbackValidation,
  guestIdParamValidation,
} from "../app/modules/guest/guest.validation";

const contact = (body: Record<string, unknown>) =>
  guestContactValidation.safeParse({ body });
const feedback = (body: Record<string, unknown>) =>
  guestFeedbackValidation.safeParse({ body });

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

  it("accepts valid guest feedback", () => {
    expect(
      feedback({
        guestName: "Ali Khan",
        guestEmail: "ali.khan@example.com",
        rating: 4,
        category: "suggestion",
        platform: "android",
      }).success
    ).toBe(true);
  });

  it("requires guest name and email on feedback", () => {
    expect(feedback({ rating: 4, category: "other" }).success).toBe(false);
    expect(
      feedback({ guestName: "Ali", guestEmail: "bad", rating: 4, category: "other" }).success
    ).toBe(false);
  });

  it("does not let a guest mark feedback as a member's", () => {
    expect(
      feedback({
        guestName: "Ali",
        guestEmail: "a@b.co",
        rating: 4,
        category: "other",
        userId: "64b000000000000000000000",
      }).success
    ).toBe(false);
  });

  it("requires a comment for a bug report", () => {
    expect(
      feedback({ guestName: "Ali", guestEmail: "a@b.co", rating: 2, category: "bug" }).success
    ).toBe(false);
  });

  it("checks the id format", () => {
    expect(guestIdParamValidation.safeParse({ params: { id: "64b000000000000000000000" } }).success).toBe(true);
    expect(guestIdParamValidation.safeParse({ params: { id: "1;drop" } }).success).toBe(false);
  });
});
