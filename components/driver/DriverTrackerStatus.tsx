"use client";
import { useEffect, useState } from "react";
import { useDriverPortal } from "./DriverPortalShell";
type Status = { hardwareTrackerConnected: boolean; trackingLive: boolean; locationState: string; lastLocationAt: string | null };
export default function DriverTrackerStatus({ bookingId }: { bookingId: string }) {
  const { request, online } = useDriverPortal();
  const [status, setStatus] = useState<Status | null>(null), [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function refresh() {
      if (!navigator.onLine || document.visibilityState !== "visible") return;
      try { const result = await request<Status>(`/api/driver/tracking/${encodeURIComponent(bookingId)}`); if (active) { setStatus(result); setError(""); } }
      catch { if (active) setError("Tracker status is unavailable. Contact dispatch if this continues."); }
    }
    void refresh(); const timer = window.setInterval(() => void refresh(), 60000);
    return () => { active = false; window.clearInterval(timer); };
  }, [bookingId, request]);
  return <section className="rounded-2xl border bg-white p-4 sm:p-5"><h2 className="font-bold">Vehicle tracking</h2>
    <p className="my-2 text-sm">Tracking uses the assigned vehicle’s Fleetalyse tracker automatically. No phone location permission or open portal is needed for the tracker to report.</p>
    <p role="status" className="text-sm">{!online ? "Offline: status may be out of date." : error || (status?.trackingLive ? "Recent tracker location received." : status?.locationState === "UNLINKED" ? "Dispatch needs to check this vehicle’s Fleetalyse registration / tracker link." : status?.locationState === "STALE" ? "Last tracker location is old; waiting for an update." : status?.locationState === "PAUSED" ? "Job location sharing is paused while you are off duty or on a break." : "Waiting for tracker data.")}</p>
    {status?.lastLocationAt && <p className="mt-2 text-xs">Last report: {new Date(status.lastLocationAt).toLocaleString("en-GB", { timeZone: "Europe/London" })}</p>}
  </section>;
}
