"use client";
import { useState } from "react";
import { adminFetch } from "@/lib/adminFetch";
export type StaffProfile = {
  title?: string; firstName?: string; middleName?: string; lastName?: string; dateOfBirth?: string;
  licenceNumber?: string; licenceIssueNumber?: string; addressLine1?: string; town?: string; county?: string; postcode?: string;
  nationalInsuranceNumber?: string; phone?: string; nextOfKin?: string; relationship?: string; nextOfKinPhone?: string;
  employmentStatus?: string; documents?: Record<string, string | undefined>;
};
const input = "min-h-11 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
const fields = [["firstName", "First name"], ["middleName", "Middle name (optional)"], ["lastName", "Last name"], ["dateOfBirth", "D.O.B", "date"], ["licenceNumber", "Driving licence number"], ["licenceIssueNumber", "Issue number"], ["addressLine1", "Address line 1"], ["town", "Town / city"], ["county", "County"], ["postcode", "Postcode"], ["nationalInsuranceNumber", "National insurance number"], ["phone", "Telephone number", "tel"], ["nextOfKin", "Next of kin"], ["nextOfKinPhone", "Next of kin phone number", "tel"]] as const;
const documents = [["passportPicture", "Right to work UK: passport picture page"], ["passportCover", "Passport front cover"], ["proofOfAddress", "Proof of address / utility bill"], ["proofOfNI", "Proof of NI / P45 / P60 / payslip"]] as const;
export default function StaffProfileFields({ value, onChange, staffId, disabled, onBusyChange }: { value: StaffProfile; onChange: (value: StaffProfile) => void; staffId?: string; disabled: boolean; onBusyChange: (busy: boolean) => void }) {
  const [busy, setBusy] = useState(""), [error, setError] = useState("");
  const change = (key: keyof StaffProfile, next: string) => onChange({ ...value, [key]: next });
  async function upload(slot: string, file?: File) {
    if (!file) return;
    setError(""); if (file.size > 12 * 1024 * 1024) { setError("Choose a file up to 12 MB."); return; }
    setBusy(slot); onBusyChange(true);
    try {
      const body = new FormData(); body.append("file", file); body.append("slot", slot); if (staffId) body.append("staffId", staffId);
      const response = await adminFetch("/api/admin/permissions/staff-documents", { method: "POST", body });
      const result = await response.json(); if (!response.ok) throw new Error(result.message || "Unable to upload supporting document.");
      onChange({ ...value, documents: { ...value.documents, [slot]: result.id } });
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); onBusyChange(false); }
  }
  async function open(id: string) {
    setError("");
    try {
      const response = await adminFetch(`/api/admin/permissions/staff-documents/${encodeURIComponent(id)}`);
      if (!response.ok) throw new Error("Unable to open supporting document.");
      const url = URL.createObjectURL(await response.blob()), link = document.createElement("a"); link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setError((e as Error).message); }
  }
  return <fieldset disabled={disabled || !!busy} className="space-y-5 rounded-xl border border-slate-200 p-4"><legend className="px-2 font-bold">Office worker details</legend>
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-sm font-semibold">Title<select aria-label="Title" className={input} value={value.title || "Mr"} onChange={e => change("title", e.target.value)}>{["Mr", "Mrs", "Miss", "Ms", "Mx", "Dr"].map(title => <option key={title}>{title}</option>)}</select></label>
      {fields.map(([key, label, ...type]) => <label key={key} className="text-sm font-semibold">{label}<input aria-label={label} className={input} type={type[0] || "text"} maxLength={200} value={String(value[key] || "")} onChange={e => change(key, e.target.value)} /></label>)}
      <label className="text-sm font-semibold">Next of kin relationship<select aria-label="Next of kin relationship" className={input} value={value.relationship || ""} onChange={e => change("relationship", e.target.value)}><option value="">Select relationship</option>{["Spouse", "Partner", "Parent", "Sibling", "Child", "Friend", "Other"].map(option => <option key={option}>{option}</option>)}</select></label>
      <label className="text-sm font-semibold">Employment status<select aria-label="Employment status" className={input} value={value.employmentStatus || "ACTIVE"} onChange={e => change("employmentStatus", e.target.value)}><option value="ACTIVE">Active</option><option value="SUSPENDED">Suspended</option><option value="LEFT">No longer employed</option></select></label>
    </div>
    <fieldset className="rounded-xl border p-3"><legend className="px-2 font-bold">Supporting documents</legend><div className="grid gap-4 sm:grid-cols-2">{documents.map(([slot, label]) => <div key={slot} className="rounded-lg border border-dashed p-3"><label className="block text-sm font-semibold">{label}<input aria-label={label} className="mt-2 block w-full text-xs" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={e => { void upload(slot, e.target.files?.[0]); e.target.value = ""; }} /></label>{value.documents?.[slot] && <div className="mt-2 flex gap-3 text-sm"><button type="button" className="underline" onClick={() => void open(value.documents![slot]!)}>View document</button><button type="button" className="underline" onClick={() => onChange({ ...value, documents: { ...value.documents, [slot]: undefined } })}>Remove</button></div>}{busy === slot && <p role="status" className="mt-2 text-sm">Uploading…</p>}</div>)}</div></fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </fieldset>;
}
