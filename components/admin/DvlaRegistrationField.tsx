"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { adminFetch } from "@/lib/adminFetch";

export type DvlaFields = Partial<Record<"make" | "colour" | "fuelType" | "engineCapacity" | "co2Emissions" | "euroEmissionsStatus" | "motExpiry" | "taxDueDate", string>>;
type Result = { registration: string; environment: "live" | "test"; fields: DvlaFields; firstRegistrationMonth: string | null; motStatus: string | null; taxStatus: string | null; checkedAt: string };
const vrn = (s: string) => s.toUpperCase().replace(/\s/g, "");
export default function DvlaRegistrationField({ value, onChange, onResult, onBusyChange, onFirstRegistrationMonth, disabled = false }: {
  value: string; onChange: (value: string) => void; onResult: (fields: DvlaFields, registration: string) => void; onBusyChange: (busy: boolean) => void; onFirstRegistrationMonth: (month: string) => void; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [result, setResult] = useState<Result | null>(null), [filled, setFilled] = useState(false);
  const controller = useRef<AbortController | null>(null), lastLookup = useRef("");
  const registration = vrn(value);
  useEffect(() => {
    setError(""); setResult(null); setFilled(false); lastLookup.current = "";
    onFirstRegistrationMonth("");
    controller.current?.abort(); setBusy(false);
    const c = new AbortController(); controller.current = c;
    // Read saved supplier metadata only; opening an existing vehicle never overwrites its form.
    const timer = window.setTimeout(() => {
      if (!/^[A-Z0-9]{2,7}$/.test(registration)) return;
      void adminFetch("/api/vehicles/admin/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ registration, cacheOnly: true }), signal: c.signal })
        .then(async r => { if (r.ok) { const d = await r.json(); if (!c.signal.aborted) { setResult(d.vehicle); onFirstRegistrationMonth(d.vehicle?.firstRegistrationMonth || ""); } } }).catch(() => {});
    }, 350);
    return () => { window.clearTimeout(timer); c.abort(); };
  }, [registration, onFirstRegistrationMonth]);
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false); }, [busy, onBusyChange]);
  async function lookup() {
    if (busy || disabled) return;
    if (!/^[A-Z0-9]{2,7}$/.test(registration)) { setError("Enter a valid registration using letters and numbers."); return; }
    controller.current?.abort(); const c = new AbortController(); controller.current = c;
    setBusy(true); setError(""); setFilled(false);
    try {
      const response = await adminFetch("/api/vehicles/admin/lookup", { method: "POST", signal: c.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ registration }) });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Vehicle lookup failed. Enter the details manually or try again.");
      if (!c.signal.aborted) { setResult(data.vehicle); onResult(data.vehicle.fields, registration); onFirstRegistrationMonth(data.vehicle.firstRegistrationMonth || ""); setFilled(true); lastLookup.current = registration; }
    } catch (e) { if (!c.signal.aborted) setError(e instanceof Error ? e.message : "Vehicle lookup failed."); }
    finally { if (!c.signal.aborted) setBusy(false); }
  }
  return <div>
    <label className="mb-2 block text-sm font-bold text-slate-700" htmlFor="dvla-registration">Registration <span className="text-red-500">*</span></label>
    <div className="flex flex-wrap gap-2"><input id="dvla-registration" value={value} required disabled={disabled || busy} onChange={e => onChange(e.target.value.toUpperCase())} onBlur={() => { if (registration && lastLookup.current !== registration) void lookup(); }} placeholder="Example: AB12 CDE" className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm uppercase" />
      <button type="button" disabled={disabled || busy || !registration} onClick={() => void lookup()} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold disabled:opacity-50">{busy ? <Loader2 size={17} className="animate-spin" /> : <Search size={17} />} {busy ? "Looking up…" : "Lookup DVLA"}</button></div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {result && <div role="status" className="mt-2 space-y-1 rounded-lg bg-blue-50 p-3 text-xs text-slate-700">
      {result.environment === "test" && <p className="font-bold text-amber-800">TEST DATA — not a real vehicle lookup.</p>}
      <p>{filled ? "DVLA details filled in. Review them and save the vehicle." : "Saved DVLA lookup information; use Lookup DVLA to fill the form."}</p>
      {result.firstRegistrationMonth && <p>First registration: <strong>{result.firstRegistrationMonth}</strong> (month only; DVLA does not provide the exact day).</p>}
      {result.motStatus && <p>MOT: {result.motStatus}</p>}{result.taxStatus && <p>Tax: {result.taxStatus}</p>}
      <p>Model, fleet category, mileage, GPS ID, dimensions and insurance are not supplied by this DVLA service. Missing fields keep their current values. Engine capacity is in cc; CO₂ is in g/km.</p>
    </div>}
  </div>;
}
