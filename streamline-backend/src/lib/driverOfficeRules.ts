import type { Prisma } from "@prisma/client";
export function driverExpiryAlerts(driver: { active: boolean; officeProfile: unknown; licenceExpiryDate: Date | null }, now = new Date()) {
  if (!driver.active) return [];
  const day = (date: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" }).format(date);
  const today = day(now), until = day(new Date(+now + 30 * 86400000));
  const profile = driver.officeProfile as { licenceExpiry?: string; dqcExpiry?: string; tachoExpiry?: string } | null;
  return [["Driving licence", profile?.licenceExpiry || (driver.licenceExpiryDate ? day(driver.licenceExpiryDate) : "")],
    ["DQC", profile?.dqcExpiry], ["Tacho card", profile?.tachoExpiry]].flatMap(([document, expiry]) =>
    expiry && /^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry <= until ? [{ document: document!, expiry, expired: expiry < today }] : []);
}
export const jsonValue = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v));
export function profileGroups(profile: unknown, legacy = "") {
  const p = profile as { licenceGroups?: string[] } | null;
  if (p?.licenceGroups?.length) return p.licenceGroups;
  // Existing records without categorised licences must be checked by the office, not guessed.
  return ["B", "C1", "C", "CE"].includes(legacy) ? [legacy] : [];
}
export function licensedFor(groups: string[], category: string) {
  const value = category.toLowerCase();
  const required = /class\s*1|c\+e|artic/.test(value) ? "CE" : /class\s*2|rigid/.test(value) ? "C" : /7[.,]5|7\.5|c1/.test(value) ? "C1" : /van|car/.test(value) ? "B" : "";
  const entitlements: Record<string, string[]> = { B: ["B", "C1", "C", "CE"], C1: ["C1", "C", "CE"], C: ["C", "CE"], CE: ["CE"] };
  return required !== "" && entitlements[required].some(group => groups.includes(group));
}
