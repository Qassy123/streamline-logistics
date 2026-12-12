"use client";

import { useState, type FormEvent } from "react";

export default function DriverPasswordSetup({ name, onSave, onSignOut }: {
  name: string;
  onSave: (currentPassword: string, password: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (password !== confirmation) { setError("Your new passwords do not match."); return; }
    if (password === currentPassword) { setError("Choose a different password from your temporary password."); return; }
    setBusy(true);
    try { await onSave(currentPassword, password); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Unable to save your password. Please try again."); }
    finally { setBusy(false); }
  }
  return <main className="flex min-h-[100dvh] items-center justify-center bg-slate-50 px-4 py-8 text-[#071D49]">
    <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <img src="/images/logos/header-logo.png" alt="Streamline Logistics" className="mb-5 h-16 w-44 rounded-lg bg-[#071D49] object-contain" />
      <h1 className="text-2xl font-bold">Set your own password</h1>
      <p className="mt-3 text-sm leading-6">Hello {name}. Before using the driver portal, replace the temporary password supplied by the office with your own password.</p>
      <form onSubmit={submit} className="mt-5 space-y-4">
        <fieldset disabled={busy} className="space-y-4">
          <label className="block text-sm font-semibold">Temporary password<input type="password" required autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} className="mt-1 min-h-12 w-full rounded-lg border border-slate-300 p-3" /></label>
          <label className="block text-sm font-semibold">New password<input type="password" required minLength={8} maxLength={72} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} className="mt-1 min-h-12 w-full rounded-lg border border-slate-300 p-3" /><span className="mt-1 block font-normal text-slate-600">Use at least 8 characters.</span></label>
          <label className="block text-sm font-semibold">Confirm new password<input type="password" required minLength={8} maxLength={72} autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} className="mt-1 min-h-12 w-full rounded-lg border border-slate-300 p-3" /></label>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <p className="text-sm text-slate-600">After saving, sign in with your new password.</p>
          <button className="min-h-12 w-full rounded-lg bg-[#FF6A00] px-4 font-bold text-white">{busy ? "Saving…" : "Save password"}</button>
          <button type="button" onClick={() => { setBusy(true); void onSignOut().catch(failure => { setError(failure instanceof Error ? failure.message : "Unable to sign out."); }).finally(() => setBusy(false)); }} className="min-h-11 w-full rounded-lg border border-slate-300 px-4 font-semibold">Sign out</button>
        </fieldset>
      </form>
    </section>
  </main>;
}
