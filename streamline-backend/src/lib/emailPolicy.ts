// This sender permits booking/payment events and explicit requests.
// Trade decisions retain their existing separate automatic outbox.
export type EmailIntent = "AUTOMATIC" | "MANUAL" | "ACCOUNT_ACCESS" | "BOOKING_CONFIRMED" | "BOOKING_PAID";
export const emailAllowed = (intent: EmailIntent = "AUTOMATIC") => intent !== "AUTOMATIC";
