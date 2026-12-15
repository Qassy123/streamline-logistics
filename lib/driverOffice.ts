import { adminFetch } from "./adminFetch";
export const officeApi = "/api/admin/drivers/office";
export const officeInput = "min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100";
export const officeButton = "inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50";
export const officePrimary = officeButton.replace("border-slate-300", "border-orange-600").replace("bg-white", "bg-orange-600 text-white hover:bg-orange-700");
export async function officeRequest<T>(path: string, body?: unknown, method = "POST", signal?: AbortSignal): Promise<T> {
  const response = await adminFetch(path.startsWith("/api/") ? path : officeApi + path, body === undefined ? { signal } : { method, signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) throw new Error(result?.error || "Unable to confirm this operation. Refresh before retrying.");
  return result as T;
}
export function openOfficePdf(result: { base64: string; filename: string }) {
  const bytes = Uint8Array.from(atob(result.base64), ch => ch.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a"); link.href = url; link.download = result.filename; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export async function officeFile(id: string) {
  const response = await adminFetch(`${officeApi}/files/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error("Unable to open document.");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a"); link.href = url; link.target = "_blank"; link.rel = "noopener"; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export const licenceLabels: Record<string, string> = { B: "(B) Car & van", C1: "7.5T licence", C: "(C) Class 2", CE: "(C+E) Class 1 + all the above" };
export type OfficeVehicle = { id: string; registration: string | null; vehicleType: string; name: string };
export type OfficeDriver = { unfinishedShifts?: { date: string; plannedFinish: string; missing: string[] }[]; expiryAlerts?: { document: string; expiry: string; expired: boolean }[]; id: string; name: string; username: string; email: string; phone: string | null; active: boolean; status: string; availability: string; portalOnDuty: boolean; vehicle: OfficeVehicle | null; officeProfile: Record<string, unknown> | null; groups: string[]; licenceNumber: string | null; licenceExpiryDate: string | null; address: string | null; emergencyContact: string | null };
export type OfficeRecord<T> = { id: string; recordKey: string; revision: number; payload: T; updatedAt: string };
export const officeTime = (value: string | null | undefined) => value ? new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }) : "Not recorded";
export const money = (value: number | string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(Number(value));
