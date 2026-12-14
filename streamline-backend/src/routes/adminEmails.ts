import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import { Prisma, type AdminUser } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { centralAdminAccess } from "../lib/centralAdmin";
import { sendEmail, emailLayout, departmentSender, manualSender, type EmailDepartment } from "../lib/email";
import { invoiceInclude } from "./invoices";
import { getStoredInvoicePdfBuffer, renderCommercialAllocationInvoicePdf } from "../lib/invoicePdf";
import { accountCategory, customerEmailTemplates, buildCustomerEmail, type MessageContext, type InvoiceSummary, type Template } from "../lib/customerEmailTemplates";
const router = Router();
class MailError extends Error { constructor(public status: number, message: string) { super(message); } }
const financeRoles = ["SUPER_ADMIN", "OFFICE_MANAGER", "ACCOUNTS"];
const canFinance = (admin: AdminUser) => financeRoles.includes(admin.role);
const eligibleCustomer = { OR: [{ accountType: { in: ["BUSINESS", "TRADE"] as ("BUSINESS" | "TRADE")[] } }, { commercialTariffAssignment: { isNot: null } }] };
const customerSelect = { id: true, name: true, companyName: true, email: true, accountNumber: true, accountType: true, accountStatus: true, accountsEmail: true, updatedAt: true,
  billingProfile: { select: { accountsEmail: true, creditLimit: true, paymentTermsDays: true } }, tradeAccount: { select: { status: true } }, commercialTariffAssignment: { select: { tariff: { select: { name: true } } } } } satisfies Prisma.UserSelect;
const selectionSchema = z.object({ customerId: z.string().min(1).max(100), templateKey: z.string().min(1).max(80), invoiceId: z.string().max(100).optional(), bookingId: z.string().max(100).optional(), quoteId: z.string().max(100).optional() });
const sendSchema = selectionSchema.extend({ requestId: z.string().uuid(), contextRevision: z.string().length(64), subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(30000) });
type Selection = z.infer<typeof selectionSchema>;
const wrap = (handler: (req: Request, res: Response, admin: AdminUser) => Promise<unknown>) => async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const access = centralAdminAccess(req), admin = access.admin;
  if (!access.authorised || !admin) return void res.status(access.status).json({ error: access.error });
  if (!["SUPER_ADMIN", "OFFICE_MANAGER", "ACCOUNTS", "DISPATCHER", "READ_ONLY"].includes(admin.role) || admin.role === "READ_ONLY" && req.method !== "GET") return void res.status(403).json({ error: "Your account cannot send customer emails." });
  try { await handler(req, res, admin); }
  catch (error) { const status = error instanceof MailError ? error.status : error instanceof z.ZodError ? 400 : 500;
    if (status === 500) console.error("Customer email operation failed", error instanceof Error ? error.name : "Unknown error");
    res.status(status).json({ error: error instanceof MailError ? error.message : error instanceof z.ZodError ? error.issues.map(i => i.message).join(" ") : "Unable to complete this email operation. Refresh and check email history before retrying." }); }
};
async function customer(id: string) {
  const row = await prisma.user.findFirst({ where: { id, ...eligibleCustomer }, select: customerSelect });
  if (!row || !accountCategory(row)) throw new MailError(404, "Choose an existing Trade, Business or Commercial customer account.");
  return row;
}
function templateFor(key: string, admin: AdminUser) {
  const template = customerEmailTemplates.find(item => item.key === key);
  if (!template) throw new MailError(400, "Choose an email category.");
  if (template.finance && !canFinance(admin)) throw new MailError(403, "Finance email categories require Accounts or Office Manager access.");
  return template;
}
type BalanceInput = { status: string; total: Prisma.Decimal; allocations: { amount: Prisma.Decimal }[]; creditNotes: { amount: Prisma.Decimal; status: string }[]; commercialMembers?: BalanceInput[] };
export function emailInvoiceBalance(invoice: BalanceInput): Prisma.Decimal {
  if (invoice.status === "PAID") return new Prisma.Decimal(0);
  if (invoice.commercialMembers?.length) return invoice.commercialMembers.reduce((sum, member) => sum.add(emailInvoiceBalance(member)), new Prisma.Decimal(0));
  const paid = invoice.allocations.reduce((sum, allocation) => sum.add(allocation.amount), new Prisma.Decimal(0));
  const credits = invoice.creditNotes.filter(note => note.status === "ISSUED").reduce((sum, note) => sum.add(note.amount), new Prisma.Decimal(0));
  return Prisma.Decimal.max(0, invoice.total.sub(paid).sub(credits)).toDecimalPlaces(2);
}
const invoiceRelations = { allocations: true, creditNotes: true, commercialMembers: { include: { allocations: true, creditNotes: true } } } satisfies Prisma.InvoiceInclude;
function invoiceSummary(row: Prisma.InvoiceGetPayload<{ include: typeof invoiceRelations }>): InvoiceSummary {
  return { id: row.id, invoiceNumber: row.invoiceNumber, status: row.status, total: row.total.toString(), dueDate: row.dueDate, paymentTerms: row.paymentTerms, commercialPeriod: row.commercialPeriod, updatedAt: row.updatedAt, balance: emailInvoiceBalance(row).toString() };
}
async function prepare(selection: Selection, admin: AdminUser, senderName = admin.name) {
  const c = await customer(selection.customerId), template = templateFor(selection.templateKey, admin);
  const context: MessageContext = { customer: c, category: accountCategory(c)! };
  if (template.context === "invoice") {
    const invoice = await prisma.invoice.findFirst({ where: { id: selection.invoiceId || "", userId: c.id, archivedCustomerId: null, commercialGroupId: null }, include: invoiceRelations });
    if (!invoice) throw new MailError(400, "Select an invoice belonging to this customer. Use the consolidated invoice where applicable.");
    context.invoice = invoiceSummary(invoice);
  }
  if (template.context === "statement") {
    const invoices = await prisma.invoice.findMany({ where: { userId: c.id, archivedCustomerId: null, commercialGroupId: null, status: { notIn: ["DRAFT", "VOID", "CANCELLED"] } }, include: invoiceRelations, orderBy: { dueDate: "asc" } });
    context.statement = invoices.map(invoiceSummary);
  }
  if (template.context === "booking") {
    const booking = await prisma.booking.findFirst({ where: { id: selection.bookingId || "", userId: c.id, archivedCustomerId: null }, include: { commercialContractShift: { select: { hours: true } }, pod: { select: { id: true } }, driverStops: { where: { evidence: { isNot: null } }, select: { id: true } } } });
    if (!booking) throw new MailError(400, "Select a booking belonging to this customer.");
    const allocation = booking.commercialAllocation as { hours?: number } | null;
    context.booking = { id: booking.id, reference: booking.reference, status: booking.status, collectionDate: booking.collectionDate, collectionWindow: booking.collectionWindow, collectionAddress: booking.collectionAddress, deliveryAddress: booking.deliveryAddress, totalPrice: booking.totalPrice.toString(), updatedAt: booking.updatedAt, proofAvailable: !!booking.pod || booking.driverStops.length > 0, shiftHours: allocation?.hours || booking.commercialContractShift?.hours || null };
  }
  if (template.context === "quote") {
    const quote = await prisma.quote.findFirst({ where: { id: selection.quoteId || "", userId: c.id, archivedCustomerId: null }, select: { id: true, status: true, totalPrice: true, collectionDate: true, collectionWindow: true, collectionAddress: true, deliveryAddress: true, updatedAt: true } });
    if (!quote) throw new MailError(400, "Select a quote belonging to this customer.");
    context.quote = { ...quote, totalPrice: quote.totalPrice?.toString() || "0" };
  }
  let draft: ReturnType<typeof buildCustomerEmail>;
  try { draft = buildCustomerEmail(template, context, process.env.FRONTEND_URL || "https://streamlinelogisticsgroup.co.uk"); }
  catch (error) { throw new MailError(400, error instanceof Error ? error.message : "Unable to prepare this email."); }
  if (!z.string().email().safeParse(draft.recipient).success) throw new MailError(400, "This account does not have a valid recipient email address. Update the customer profile first.");
  const contextRevision = crypto.createHash("sha256").update(JSON.stringify({ context, templateKey: template.key, recipient: draft.recipient, senderName })).digest("hex");
  return { context, draft, template, contextRevision };
}
router.get("/", wrap(async (_req, res, admin) => {
  const customers = await prisma.user.findMany({ where: eligibleCustomer, select: { id: true, name: true, companyName: true, email: true, accountType: true, accountNumber: true, commercialTariffAssignment: { select: { tariffId: true } } }, orderBy: [{ companyName: "asc" }, { name: "asc" }] });
  res.json({ customers: customers.map(c => ({ id: c.id, name: c.companyName || c.name, email: c.email, accountNumber: c.accountNumber, category: c.commercialTariffAssignment ? "COMMERCIAL" : c.accountType === "TRADE" ? "TRADE" : "BUSINESS" })), templates: customerEmailTemplates.filter(t => !t.finance || canFinance(admin)), canSend: admin.role !== "READ_ONLY" });
}));
router.get("/customers/:id", wrap(async (req, res, admin) => {
  const c = await customer(String(req.params.id));
  const [bookings, quotes, invoices, history] = await Promise.all([
    prisma.booking.findMany({ where: { userId: c.id, archivedCustomerId: null }, select: { id: true, reference: true, status: true, collectionDate: true }, orderBy: { collectionDate: "desc" } }),
    prisma.quote.findMany({ where: { userId: c.id, archivedCustomerId: null }, select: { id: true, status: true, totalPrice: true }, orderBy: { createdAt: "desc" } }),
    canFinance(admin) ? prisma.invoice.findMany({ where: { userId: c.id, archivedCustomerId: null, commercialGroupId: null, status: { notIn: ["VOID", "CANCELLED"] } }, include: invoiceRelations, orderBy: { createdAt: "desc" } }) : Promise.resolve([]),
    prisma.customerEmailMessage.findMany({ where: { customerId: c.id, templateKey: { in: customerEmailTemplates.filter(t => !t.finance || canFinance(admin)).map(t => t.key) } }, select: { id: true, subject: true, recipient: true, senderName: true, status: true, lastError: true, createdAt: true, updatedAt: true, sentAt: true, templateKey: true }, orderBy: { createdAt: "desc" }, take: 50 }),
  ]);
  res.json({ bookings, quotes, invoices: invoices.map(invoiceSummary), history });
}));
router.get("/messages/:id", wrap(async (req, res, admin) => {
  const message = await prisma.customerEmailMessage.findUnique({ where: { id: String(req.params.id) } });
  if (!message) throw new MailError(404, "Saved email not found.");
  await customer(message.customerId); templateFor(message.templateKey, admin);
  res.json({ requestId: message.id, customerId: message.customerId, templateKey: message.templateKey, invoiceId: message.invoiceId, bookingId: message.bookingId, quoteId: message.quoteId,
    draft: { subject: message.subject, body: message.body, recipient: message.recipient, contextRevision: message.contextRevision,
      from: manualSender(message.department as EmailDepartment, message.senderName), senderName: message.senderName,
      attachment: message.invoiceId ? "Previously selected invoice PDF" : null } });
}));
router.post("/preview", wrap(async (req, res, admin) => {
  const result = await prepare(selectionSchema.parse(req.body), admin);
  res.json({ ...result.draft, contextRevision: result.contextRevision, accountCategory: result.context.category,
    from: manualSender(result.draft.department, admin.name), senderName: admin.name, attachment: result.context.invoice ? `invoice-${result.context.invoice.invoiceNumber}.pdf` : null });
}));
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
router.post("/send", wrap(async (req, res, admin) => {
  const input = sendSchema.parse(req.body), payloadHash = crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const previous = await prisma.customerEmailMessage.findUnique({ where: { id: input.requestId } });
  if (previous && previous.payloadHash !== payloadHash) throw new MailError(409, "This send request belongs to different email content. Prepare the message again.");
  if (previous?.status === "SENT") return void res.json({ success: true, alreadySent: true, id: previous.id });
  const senderName = previous?.senderName || admin.name;
  const prepared = await prepare(input, admin, senderName);
  if (prepared.contextRevision !== input.contextRevision) throw new MailError(409, "The customer, booking or invoice details changed. Generate the email again before sending.");
  if (previous && Date.now() - +previous.createdAt > 23 * 3600000) throw new MailError(409, "This older email attempt needs an office review before resending. Check its history and delivery status first.");
  const attachments: { filename: string; content: Buffer }[] = [];
  if (prepared.context.invoice) {
    const invoice = await prisma.invoice.findFirst({ where: { id: prepared.context.invoice.id, userId: input.customerId, archivedCustomerId: null, commercialGroupId: null }, include: invoiceInclude() });
    if (!invoice || ["DRAFT", "VOID", "CANCELLED"].includes(invoice.status)) throw new MailError(409, "This invoice can no longer be emailed in its current state.");
    attachments.push({ filename: `invoice-${invoice.invoiceNumber}.pdf`, content: invoice.commercialPeriod ? await renderCommercialAllocationInvoicePdf(invoice) : await getStoredInvoicePdfBuffer(invoice) });
  }
  const claimed = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"customer-email:" + input.requestId},0))`;
    const existing = await tx.customerEmailMessage.findUnique({ where: { id: input.requestId } });
    if (existing?.payloadHash && existing.payloadHash !== payloadHash) throw new MailError(409, "This send request belongs to different content.");
    if (existing?.status === "SENT") return false;
    if (existing?.status === "SENDING" && Date.now() - +existing.updatedAt < 90000) throw new MailError(409, "This email is still being sent. Check history before retrying.");
    if (existing) await tx.customerEmailMessage.update({ where: { id: existing.id }, data: { status: "SENDING", lastError: null } });
    else await tx.customerEmailMessage.create({ data: { id: input.requestId, customerId: input.customerId, accountCategory: prepared.context.category, templateKey: input.templateKey, recipient: prepared.draft.recipient, department: prepared.draft.department, subject: input.subject, body: input.body, payloadHash, contextRevision: input.contextRevision, createdBy: admin.id, senderName, invoiceId: prepared.context.invoice?.id, bookingId: prepared.context.booking?.id, quoteId: prepared.context.quote?.id } });
    return true;
  });
  if (!claimed) return void res.json({ success: true, alreadySent: true, id: input.requestId });
  let accepted = false;
  try {
    const result = await sendEmail({ intent: "MANUAL", senderName, to: prepared.draft.recipient, department: prepared.draft.department,
      subject: input.subject, html: emailLayout(escape(input.subject), input.body.split(/\n\n+/).map(p => `<p>${escape(p).replace(/\n/g, "<br/>")}</p>`).join("") + `<div style="margin-top:24px;padding-top:16px;border-top:1px solid #d7e6ff;font-size:14px;color:#071D49;">Sent by <strong>${escape(senderName)}</strong><br/>Streamline Logistics Group</div>`, prepared.draft.department), attachments,
      idempotencyKey: `customer-mail-${input.requestId}` });
    if ("skipped" in result || result.error || !result.data?.id) {
      await prisma.customerEmailMessage.update({ where: { id: input.requestId }, data: { status: "FAILED", lastError: "The email provider did not accept this message. Check email configuration and retry the same message." } });
      return void res.status(502).json({ error: "Email was not accepted by the provider. Your message is saved in history; retry the same message after checking the sender configuration." });
    }
    accepted = true;
    await prisma.$transaction(async tx => {
      await tx.customerEmailMessage.update({ where: { id: input.requestId }, data: { status: "SENT", sentAt: new Date(), providerMessageId: result.data!.id, lastError: null } });
      await tx.emailLog.upsert({ where: { id: `manual-${input.requestId}` }, update: {}, create: { id: `manual-${input.requestId}`, userId: input.customerId, invoiceId: prepared.context.invoice?.id, bookingId: prepared.context.booking?.id, quoteId: prepared.context.quote?.id,
        type: prepared.context.invoice ? "INVOICE" : "OTHER", status: "SENT", recipient: prepared.draft.recipient, subject: input.subject, providerMessageId: result.data!.id, sentAt: new Date() } });
    });
    res.json({ success: true, id: input.requestId, recipient: prepared.draft.recipient });
  } catch {
    await prisma.customerEmailMessage.update({ where: { id: input.requestId }, data: { status: "UNKNOWN", lastError: accepted ? "Provider accepted the message; local confirmation needs reconciliation. Retry only this same request." : "Delivery could not be confirmed. Retry only this same request to avoid duplicates." } }).catch(() => {});
    res.status(502).json({ error: "Delivery could not be confirmed. Check email history. Retry this same message without editing it so the existing delivery request is reused." });
  }
}));
router.get("/enquiries", wrap(async (req, res) => {
  const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
  const [enquiries, total] = await Promise.all([prisma.contactEnquiry.findMany({ orderBy: { createdAt: "desc" }, skip: (page - 1) * 25, take: 25 }), prisma.contactEnquiry.count()]);
  res.json({ enquiries, page, pages: Math.max(1, Math.ceil(total / 25)), total });
}));
export default router;
