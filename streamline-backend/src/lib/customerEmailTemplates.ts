import type { EmailDepartment } from "./email";
export type AccountCategory = "BUSINESS" | "TRADE" | "COMMERCIAL";
export type Template = { key: string; label: string; department: EmailDepartment; context: "none" | "invoice" | "booking" | "quote" | "statement"; categories: AccountCategory[]; finance: boolean };
const all: AccountCategory[] = ["BUSINESS", "TRADE", "COMMERCIAL"];
const make = (key: string, label: string, department: EmailDepartment, context: Template["context"] = "none", categories = all, finance = department === "accounts"): Template => ({ key, label, department, context, categories, finance });
export const customerEmailTemplates: Template[] = [
  make("custom", "Custom email", "info"),
  make("quote", "Quote details", "bookings", "quote"), make("quote_follow_up", "Quote follow-up", "bookings", "quote"),
  make("booking_confirmation", "Booking confirmation (copy)", "bookings", "booking"),
  make("booking_update", "Booking update", "bookings", "booking"), make("collection_details", "Collection reminder / details", "operations", "booking"),
  make("delivery_update", "Delivery progress update", "operations", "booking"), make("delivery_completed", "Delivery completed", "operations", "booking"),
  make("pod", "Delivery information and proof of delivery", "operations", "booking"), make("booking_cancelled", "Booking cancellation", "bookings", "booking"),
  make("invoice", "Invoice with PDF attachment", "accounts", "invoice"), make("invoice_reminder", "Invoice payment reminder", "accounts", "invoice"),
  make("invoice_due_today", "Invoice due today", "accounts", "invoice"), make("invoice_overdue", "Overdue invoice reminder", "accounts", "invoice"),
  make("payment_received", "Payment receipt (copy)", "accounts", "invoice"), make("statement", "Outstanding account statement", "accounts", "statement"),
  make("payment_query", "Invoice / payment query", "accounts", "invoice"),
  make("welcome", "Welcome / account setup", "support"), make("login_help", "Account login help", "support"),
  make("account_status", "Current account status", "support"),
  make("trade_approved", "Trade account approval", "accounts", "none", ["TRADE"]),
  make("trade_rejected", "Trade application declined", "accounts", "none", ["TRADE"]),
  make("trade_suspended", "Trade account suspended", "accounts", "none", ["TRADE"]),
  make("trade_reactivated", "Trade account reactivated", "accounts", "none", ["TRADE"]),
  make("credit", "Trade credit / payment terms", "accounts", "none", ["TRADE"]),
  make("shift", "Commercial shift details", "operations", "booking", ["COMMERCIAL"]),
  make("shift_invoice", "Commercial shift invoice", "accounts", "invoice", ["COMMERCIAL"]),
  make("weekly_invoice", "Commercial weekly invoice", "accounts", "invoice", ["COMMERCIAL"]),
  make("monthly_invoice", "Commercial monthly invoice", "accounts", "invoice", ["COMMERCIAL"]),
  make("tariff", "Commercial tariff details", "accounts", "none", ["COMMERCIAL"]),
];
export type EmailCustomer = { id: string; name: string; companyName: string | null; email: string; accountNumber: string | null; accountType: string; accountStatus: string; accountsEmail: string | null; updatedAt: Date; billingProfile: { accountsEmail: string | null; creditLimit: unknown; paymentTermsDays: number | null } | null; tradeAccount: { status: string } | null; commercialTariffAssignment: { tariff: { name: string } } | null };
export type InvoiceSummary = { id: string; invoiceNumber: string; total: unknown; balance: string; status: string; paymentTerms?: string | null; dueDate: Date | null; commercialPeriod: string | null; updatedAt: Date };
export type BookingSummary = { id: string; reference: string; status: string; collectionDate: Date; collectionWindow: string; collectionAddress: string; deliveryAddress: string; totalPrice: unknown; updatedAt: Date; proofAvailable: boolean; shiftHours: number | null };
export type QuoteSummary = { id: string; status: string; totalPrice: unknown; collectionDate: Date; collectionWindow: string; collectionAddress: string; deliveryAddress: string; updatedAt: Date };
export type MessageContext = { customer: EmailCustomer; category: AccountCategory; invoice?: InvoiceSummary; booking?: BookingSummary; quote?: QuoteSummary; statement?: InvoiceSummary[] };
export const accountCategory = (customer: Pick<EmailCustomer, "accountType" | "commercialTariffAssignment">): AccountCategory | null => customer.commercialTariffAssignment ? "COMMERCIAL" : customer.accountType === "TRADE" ? "TRADE" : customer.accountType === "BUSINESS" ? "BUSINESS" : null;
const money = (value: unknown) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(Number(value));
const date = (value: Date | null) => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "medium" }).format(new Date(value)) : "Not specified";
const day = (value: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" }).format(value);
export function buildCustomerEmail(template: Template, context: MessageContext, frontendUrl: string, now = new Date()) {
  const { customer: c, category, invoice: i, booking: b, quote: q } = context;
  if (!template.categories.includes(category)) throw new Error("This email category is not available for this account type.");
  if (template.context === "invoice" && !i || template.context === "booking" && !b || template.context === "quote" && !q) throw new Error(`Select a ${template.context} belonging to this customer.`);
  if (i && ["DRAFT", "VOID", "CANCELLED"].includes(i.status)) throw new Error("Select an issued or paid invoice. Pending invoices must be finalised through the existing invoice process first.");
  const name = c.companyName || c.name, label = category === "TRADE" ? "Trade" : category === "COMMERCIAL" ? "Commercial" : "Business";
  const account = `${name}${c.accountNumber ? ` (${c.accountNumber})` : ""}`;
  const recipient = template.department === "accounts" ? c.billingProfile?.accountsEmail || c.accountsEmail || c.email : c.email;
  const base = frontendUrl.replace(/\/$/, "");
  const terms = category === "TRADE" ? "Your Trade invoices follow the monthly cycle: issued on the 1st, with payment due by the 15th of that month. The due date on each issued invoice applies." : category === "COMMERCIAL" ? `Please follow the payment terms and due date shown on your Commercial invoice.${c.billingProfile?.paymentTermsDays != null ? ` Your recorded payment terms are ${c.billingProfile.paymentTermsDays} days.` : ""}` : "Your Business bookings use the standard payment process. Please follow the payment request or the due date shown on any issued invoice.";
  const invoiceTerms = i?.paymentTerms ? `Payment terms: ${i.paymentTerms}` : terms;
  let subject = `${template.label} - ${account}`, text = "";
  const invoiceText = i ? `Invoice: ${i.invoiceNumber}\nInvoice total (including VAT): ${money(i.total)}\nOutstanding balance: ${money(i.balance)}\nDue date: ${date(i.dueDate)}` : "";
  const bookingText = b ? `Booking: ${b.reference}\nCollection: ${date(b.collectionDate)}, ${b.collectionWindow}\nFrom: ${b.collectionAddress}\nTo: ${b.deliveryAddress}\nCurrent status: ${b.status.replace(/_/g, " ")}` : "";
  switch (template.key) {
    case "custom": return { subject: "", body: "", recipient, department: template.department };
    case "quote": case "quote_follow_up":
      subject = `${template.key === "quote" ? "Quote details" : "Following up on your quote"} - ${q!.id}`;
      text = `Here are the details of your ${label} account quote.\n\nQuote reference: ${q!.id}\nQuoted total (including VAT): ${money(q!.totalPrice)}\nCollection: ${date(q!.collectionDate)}, ${q!.collectionWindow}\nFrom: ${q!.collectionAddress}\nTo: ${q!.deliveryAddress}\n\nReview the quote: ${base}/quote/${encodeURIComponent(q!.id)}\nPlease contact us to confirm current validity and availability before booking.`; break;
    case "booking_confirmation":
      if (!["CONFIRMED", "ASSIGNED", "IN_PROGRESS", "COMPLETED"].includes(b!.status)) throw new Error("This booking has not been confirmed.");
      subject = `Booking confirmation - ${b!.reference}`; text = `Here is a copy of the confirmed booking details for your ${label} account.\n\n${bookingText}`; break;
    case "booking_update": case "collection_details": case "delivery_update":
      subject = `${template.label} - ${b!.reference}`; text = `Please see the current details for your ${label} booking below.\n\n${bookingText}\n\nPlease reply if you need to discuss the collection or delivery arrangements.`; break;
    case "delivery_completed":
      if (b!.status !== "COMPLETED") throw new Error("This booking is not completed.");
      subject = `Delivery completed - ${b!.reference}`; text = `Your delivery is recorded as completed.\n\n${bookingText}\n\nYou can review your completed booking in your customer portal: ${base}/dashboard/bookings`; break;
    case "pod":
      if (!b!.proofAvailable) throw new Error("No saved delivery proof is available for this booking yet.");
      subject = `Delivery information and POD - ${b!.reference}`; text = `Delivery photos and any recorded recipient name and signature are available for booking ${b!.reference}.\n\nSign in to your customer portal and select Delivery info + POD on the completed booking: ${base}/dashboard/bookings`; break;
    case "booking_cancelled":
      if (b!.status !== "CANCELLED") throw new Error("This booking is not cancelled.");
      subject = `Booking cancelled - ${b!.reference}`; text = `Our records show this booking as cancelled.\n\n${bookingText}\n\nAny payment or refund queries will be handled separately by our Accounts team.`; break;
    case "invoice": case "shift_invoice": case "weekly_invoice": case "monthly_invoice":
      if (template.key === "shift_invoice" && !i!.commercialPeriod) throw new Error("Select a Commercial shift invoice.");
      if (template.key === "weekly_invoice" && i!.commercialPeriod?.length !== 10) throw new Error("Select a Commercial weekly-period invoice.");
      if (template.key === "monthly_invoice" && i!.commercialPeriod?.length !== 7) throw new Error("Select a Commercial monthly invoice.");
      subject = `${template.label} - ${i!.invoiceNumber}`; text = `Please find your ${label} account invoice attached.\n\n${invoiceText}\n\n${invoiceTerms}\nPlease use invoice number ${i!.invoiceNumber} as your payment reference.`; break;
    case "invoice_reminder": case "invoice_due_today": case "invoice_overdue":
      if (Number(i!.balance) <= 0) throw new Error("This invoice has no outstanding balance. A reminder cannot be sent.");
      if (template.key === "invoice_due_today" && (!i!.dueDate || day(i!.dueDate) !== day(now))) throw new Error("This invoice is not due today.");
      if (template.key === "invoice_overdue" && (!i!.dueDate || day(i!.dueDate) >= day(now))) throw new Error("This invoice is not overdue.");
      subject = `${template.label} - ${i!.invoiceNumber}`; text = `This is a reminder about the outstanding balance on your ${label} account invoice.\n\n${invoiceText}\n\n${invoiceTerms}\nIf you have already paid, please reply with the payment details so we can reconcile your account.`; break;
    case "payment_received":
      if (i!.status !== "PAID") throw new Error("Select an invoice recorded as paid before sending a payment receipt.");
      subject = `Payment receipt - ${i!.invoiceNumber}`; text = `Thank you. Invoice ${i!.invoiceNumber} is recorded as paid. A copy is attached.\n\n${invoiceText}`; break;
    case "payment_query": subject = `Payment query - ${i!.invoiceNumber}`; text = `We are contacting you about this invoice on your ${label} account.\n\n${invoiceText}\n\nPlease reply with any query or payment reference you would like our Accounts team to review.`; break;
    case "statement": {
      const open = (context.statement || []).filter(row => Number(row.balance) > 0);
      const total = open.reduce((sum, row) => sum + Math.round(Number(row.balance) * 100), 0) / 100;
      text = `Please see the outstanding invoice statement for your ${label} account.\n\n${open.length ? open.map(row => `${row.invoiceNumber} - balance ${money(row.balance)} - due ${date(row.dueDate)}`).join("\n") : "There are currently no outstanding issued invoices."}\n\nTotal outstanding: ${money(total)}\n\nPlease follow the individual invoice due dates listed above. If you have already paid, reply with the payment reference so we can reconcile your account.`; break;
    }
    case "welcome": text = `Welcome to Streamline Logistics Group. Your ${label} account is ${account}.\n\nSign in using your registered email address: ${c.email}\nCustomer portal: ${base}/login\n\nIf you need to set or reset your password, request a secure link here: ${base}/account-recovery?kind=customer\n\n${terms}`; break;
    case "login_help": text = `You can access your ${label} account using ${c.email}.\n\nSign in: ${base}/login\nRequest sign-in help or a password reset: ${base}/account-recovery?kind=customer\n\nFor your security, we will never ask you to send your password by email.`; break;
    case "account_status": text = `The current status of your ${label} account ${account} is ${c.accountStatus.replace(/_/g, " ")}. Please contact us if you would like to discuss your account.`; break;
    case "trade_approved": case "trade_reactivated":
      if (c.tradeAccount?.status !== "APPROVED" || c.accountStatus !== "ACTIVE") throw new Error("This Trade account is not currently approved and active.");
      text = `Your Trade account is approved and active. You can book using your approved credit, subject to your available balance.\n\n${terms}`; break;
    case "trade_rejected":
      if (c.tradeAccount?.status !== "REJECTED") throw new Error("This Trade application is not recorded as declined.");
      text = "Your Trade account application is recorded as declined. Please contact our Accounts team if you would like to discuss the decision."; break;
    case "trade_suspended":
      if (c.tradeAccount?.status !== "SUSPENDED" && c.accountStatus !== "SUSPENDED") throw new Error("This Trade account is not suspended.");
      text = "Your Trade account is currently suspended. Please contact our Accounts team to discuss the account and any outstanding invoices."; break;
    case "credit": text = `Please see the current Trade payment terms for ${account}.\n\n${terms}${c.billingProfile?.creditLimit != null ? `\n\nRecorded credit limit: ${money(c.billingProfile.creditLimit)}` : ""}\n\nAvailable credit depends on your current account commitments.`; break;
    case "shift":
      if (!b!.shiftHours) throw new Error("Select a Commercial shift booking.");
      subject = `Commercial shift details - ${b!.reference}`; text = `Please see your planned Commercial shift details.\n\n${bookingText}\nPlanned shift: ${b!.shiftHours} hours`; break;
    case "tariff": text = `Your current Commercial tariff is ${c.commercialTariffAssignment?.tariff.name || "not assigned"}. Please contact our Accounts team if you would like to review the rates or discuss future shifts.`; break;
    default: throw new Error("Choose a supported email category.");
  }
  return { subject, recipient, department: template.department, body: `Hello ${name},\n\n${text}\n\nKind regards,\n${template.department === "accounts" ? "Accounts" : template.department === "operations" ? "Operations" : template.department === "bookings" ? "Bookings" : "Customer Support"} Team\nStreamline Logistics Group\n07301827224` };
}
