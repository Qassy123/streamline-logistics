import { prisma } from "./prisma";
import { jsonValue } from "./driverOfficeRules";
export function driverSmsReady() {
  return process.env.DRIVER_ASSIGNMENT_SMS_ENABLED === "true" && /^AC[0-9a-f]{32}$/i.test(process.env.TWILIO_ACCOUNT_SID || "") && !!process.env.TWILIO_AUTH_TOKEN && /^\+[1-9]\d{7,14}$/.test(process.env.TWILIO_FROM_NUMBER || "");
}
let running = false;
export async function processDriverAssignmentSms() {
  if (running || !driverSmsReady()) return;
  running = true;
  try {
    const stale = await prisma.driverOfficeRecord.findMany({ where: { kind: "ASSIGNMENT_SMS", payload: { path: ["status"], equals: "SENDING" }, updatedAt: { lt: new Date(Date.now() - 120000) } }, take: 100 });
    for (const r of stale) await prisma.driverOfficeRecord.updateMany({ where: { id: r.id, revision: r.revision }, data: { payload: jsonValue({ ...(r.payload as object), status: "UNCERTAIN", error: "Check provider records before retrying." }), revision: { increment: 1 } } });
    const rows = await prisma.driverOfficeRecord.findMany({ where: { kind: "ASSIGNMENT_SMS", payload: { path: ["status"], equals: "QUEUED" } }, orderBy: { createdAt: "asc" }, take: 10 });
    for (const r of rows) {
      const p = r.payload as { phone: string; message: string; status: string };
      const booking = r.bookingId ? await prisma.booking.findUnique({ where: { id: r.bookingId } }) : null;
      if (!booking || booking.driverId !== r.driverId || !["ASSIGNED", "CONFIRMED"].includes(booking.status)) {
        await prisma.driverOfficeRecord.updateMany({ where: { id: r.id, revision: r.revision }, data: { payload: jsonValue({ ...p, status: "SKIPPED" }), revision: { increment: 1 } } }); continue;
      }
      if (+r.createdAt < Date.now() - 24 * 3600000) {
        await prisma.driverOfficeRecord.updateMany({ where: { id: r.id, revision: r.revision }, data: { payload: jsonValue({ ...p, status: "EXPIRED" }), revision: { increment: 1 } } }); continue;
      }
      const claim = await prisma.driverOfficeRecord.updateMany({ where: { id: r.id, revision: r.revision }, data: { payload: jsonValue({ ...p, status: "SENDING" }), revision: { increment: 1 } } });
      if (!claim.count) continue;
      let status = "UNCERTAIN", providerId: string | undefined;
      let phone = p.phone.replace(/[\s()-]/g, ""); if (/^07\d{9}$/.test(phone)) phone = "+44" + phone.slice(1);
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) status = "INVALID_NUMBER";
      else try {
        const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ To: phone, From: process.env.TWILIO_FROM_NUMBER!, Body: p.message }), signal: AbortSignal.timeout(15000), redirect: "error" });
        const data = await response.json().catch(() => null);
        if (response.ok && /^SM[0-9a-f]{32}$/i.test(data?.sid || "")) { status = "ACCEPTED"; providerId = data.sid; }
        else if (response.status >= 400 && response.status < 500) status = "FAILED";
      } catch { /* An unknown send must not be automatically duplicated. */ }
      await prisma.driverOfficeRecord.updateMany({ where: { id: r.id, revision: r.revision + 1 }, data: { payload: jsonValue({ ...p, status, providerId }), revision: { increment: 1 } } });
    }
  } finally { running = false; }
}
