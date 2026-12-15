"use client";
import { useState } from "react";

export default function VehicleFirstRegistrationField({ value, month, onChange, disabled = false }: {
  value: string; month: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [enterExact, setEnterExact] = useState(false);
  const monthOnly = Boolean(month && !value && !enterExact);
  return <div>
    <label className="block text-sm font-bold text-slate-700">Date of First Registration
      <input type={monthOnly ? "month" : "date"} value={monthOnly ? month : value} readOnly={monthOnly} disabled={disabled} onChange={e => onChange(e.target.value)} className="mt-2 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-normal" />
    </label>
    {month && <p className="mt-2 text-xs text-slate-600">DVLA supplies {month} (month and year only). The exact day is not supplied.</p>}
    {monthOnly && <button type="button" disabled={disabled} className="mt-2 text-xs font-semibold text-blue-700 underline" onClick={() => setEnterExact(true)}>Enter exact date from vehicle documents</button>}
    {month && enterExact && !value && <button type="button" disabled={disabled} className="mt-2 text-xs font-semibold text-blue-700 underline" onClick={() => setEnterExact(false)}>Use DVLA month and year</button>}
  </div>;
}
