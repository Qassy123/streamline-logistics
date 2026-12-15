import { z } from "zod";

export class DvlaError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function normaliseVrn(value: unknown) {
  if (typeof value !== "string" || value.length > 20) throw new DvlaError(400, "Enter a valid UK registration.");
  const vrn = value.toUpperCase().replace(/\s/g, "");
  if (!/^[A-Z0-9]{2,7}$/.test(vrn)) throw new DvlaError(400, "Enter a registration using letters and numbers only.");
  return vrn;
}
export function dvlaEnvironment() {
  const environment = process.env.DVLA_ENVIRONMENT || "live";
  if (environment !== "live" && environment !== "test") throw new DvlaError(503, "DVLA lookup configuration needs attention.");
  return environment;
}
const optionalText = z.string().max(120).optional();
const optionalNumber = z.number().finite().nonnegative().optional();
const vehicleSchema = z.object({
  registrationNumber: z.string(), make: optionalText, colour: optionalText, fuelType: optionalText,
  engineCapacity: optionalNumber, co2Emissions: optionalNumber, euroStatus: optionalText,
  monthOfFirstRegistration: optionalText, motExpiryDate: optionalText, taxDueDate: optionalText,
  motStatus: optionalText, taxStatus: optionalText,
});
export type DvlaFields = Partial<Record<"make" | "colour" | "fuelType" | "engineCapacity" | "co2Emissions" | "euroEmissionsStatus" | "motExpiry" | "taxDueDate", string>>;
export type DvlaResult = { registration: string; environment: "live" | "test"; fields: DvlaFields; firstRegistrationMonth: string | null; motStatus: string | null; taxStatus: string | null; checkedAt: string };
const exactDate = (value?: string) => value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : undefined;
export function mapDvlaVehicle(body: unknown, registration: string, environment: "live" | "test"): DvlaResult {
  const parsed = vehicleSchema.safeParse(body);
  if (!parsed.success || !/^[A-Za-z0-9 ]{2,10}$/.test(parsed.data.registrationNumber) || parsed.data.registrationNumber.toUpperCase().replace(/\s/g, "") !== registration) throw new DvlaError(502, "DVLA returned an unexpected vehicle response. Your form has not been changed.");
  const v = parsed.data, fields: DvlaFields = {};
  if (v.make?.trim()) fields.make = v.make.trim();
  if (v.colour?.trim()) fields.colour = v.colour.trim();
  if (v.fuelType?.trim()) fields.fuelType = ({ DIESEL: "Diesel", PETROL: "Petrol", ELECTRICITY: "Electric", ELECTRIC: "Electric", "HYBRID ELECTRIC": "Hybrid", "PETROL/ELECTRIC": "Hybrid", "PETROL/ELECTRICITY": "Hybrid" } as Record<string,string>)[v.fuelType.toUpperCase()] || v.fuelType.trim();
  if (v.engineCapacity !== undefined) fields.engineCapacity = String(v.engineCapacity);
  if (v.co2Emissions !== undefined) fields.co2Emissions = String(v.co2Emissions);
  if (v.euroStatus?.trim()) fields.euroEmissionsStatus = v.euroStatus.trim().replace(/^EURO\s*/i, "Euro ");
  const mot = exactDate(v.motExpiryDate), tax = exactDate(v.taxDueDate);
  if (mot) fields.motExpiry = mot;
  if (tax) fields.taxDueDate = tax;
  return { registration, environment, fields, firstRegistrationMonth: v.monthOfFirstRegistration && /^\d{4}-(0[1-9]|1[0-2])$/.test(v.monthOfFirstRegistration) ? v.monthOfFirstRegistration : null, motStatus: v.motStatus || null, taxStatus: v.taxStatus || null, checkedAt: new Date().toISOString() };
}

// Serialise upstream starts below DVLA's default 2 requests/second, including concurrent staff lookups.
let nextStart = 0;
const pending = new Map<string, Promise<DvlaResult>>();
export async function lookupDvla(value: unknown): Promise<DvlaResult> {
  const registration = normaliseVrn(value), environment = dvlaEnvironment();
  const key = (environment === "live" ? process.env.DVLA_API_KEY : process.env.DVLA_TEST_API_KEY)?.trim();
  if (!key) throw new DvlaError(503, "DVLA lookup is not configured yet. You can still enter vehicle details manually.");
  const id = `${environment}:${registration}`, existing = pending.get(id);
  if (existing) return existing;
  const task = (async () => {
    const wait = Math.max(0, nextStart - Date.now());
    if (wait > 5000) throw new DvlaError(429, "Several vehicle lookups are in progress. Please try again shortly.");
    nextStart = Date.now() + wait + 550;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    let response: Response;
    try {
      response = await fetch(`https://${environment === "test" ? "uat." : ""}driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        headers: { "Content-Type": "application/json", "Accept": "application/json", "x-api-key": key },
        body: JSON.stringify({ registrationNumber: registration }),
      });
    } catch { throw new DvlaError(503, "DVLA could not be reached. Try again or enter the details manually."); }
    if (!response.ok) {
      const errors: Record<number, [number, string]> = {
        400: [400, "DVLA could not recognise that registration. Check it and try again."],
        404: [404, "No vehicle was found at DVLA for that registration."],
        401: [503, "DVLA rejected the server's API key. Please ask an administrator to check the configuration."],
        403: [503, "DVLA lookup access is not enabled for the server's API key."],
        429: [429, "DVLA's lookup limit was reached. Please wait and try again."],
      };
      const [status, message] = errors[response.status] || [503, "DVLA is temporarily unavailable. Your vehicle details have not been changed."];
      // Never relay provider response bodies or headers, which may include credentials.
      throw new DvlaError(status, message);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new DvlaError(502, "DVLA returned an unreadable response. Please try again."); }
    return mapDvlaVehicle(body, registration, environment);
  })();
  pending.set(id, task);
  try { return await task; } finally { pending.delete(id); }
}
