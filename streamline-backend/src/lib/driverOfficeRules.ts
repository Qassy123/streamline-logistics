import type { Prisma } from "@prisma/client";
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
  return required !== "" && (groups.includes(required) || groups.includes("CE"));
}
