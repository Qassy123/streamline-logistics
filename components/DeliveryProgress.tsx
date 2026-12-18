"use client";
import StopTimestamps from "./StopTimestamps";
import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { adminFetch } from "@/lib/adminFetch";
const Map = dynamic(() => import("@/components/admin/FleetTrackingMap"), { ssr: false, loading: () => <p>Loading map…</p> });
type Progress = { reference: string; driverName: string | null; registration: string | null; trackingLive: boolean; lastLocationAt: string | null; latestLocation: { latitude: number; longitude: number; accuracy: number | null; capturedAt: string } | null; estimateError: string | null; estimateNote: string; stops: { type?: string; enRouteAt?: string | null; arrivedAt?: string | null; id: string; label: string; address: string; status: string; completedAt: string | null; estimate: { arrivalAt: string; minutes: number } | null }[] };
export default function DeliveryProgress({ bookingId, admin = false }: { bookingId: string; admin?: boolean }) {
  const [data, setData] = useState<Progress | null>(null), [error, setError] = useState("");
  const load = useCallback(async (signal?: AbortSignal) => {
    try { const base = process.env.NEXT_PUBLIC_API_BASE_URL || process.env.NEXT_PUBLIC_API_URL || "https://streamline-logistics-production.up.railway.app";
      const response = admin ? await adminFetch(`/api/admin/drivers/office/tracking/${encodeURIComponent(bookingId)}`, { signal }) : await fetch(`${base}/api/bookings/me/${encodeURIComponent(bookingId)}/progress`, { headers: { Authorization: `Bearer ${localStorage.getItem("streamline_auth_token") || ""}` }, cache: "no-store", signal });
      const r = await response.json(); if (!response.ok) throw new Error(r.error || "Unable to load tracking."); if (!signal?.aborted) { setData(r); setError(""); }
    } catch (e) { if (!signal?.aborted) setError((e as Error).message); }
  }, [bookingId, admin]);
  useEffect(() => { const abort = new AbortController(); void Promise.resolve().then(() => load(abort.signal)); const timer = setInterval(() => { if (document.visibilityState === "visible") void load(abort.signal); }, 30000); return () => { abort.abort(); clearInterval(timer); }; }, [load]);
  const point = data?.latestLocation;
  return <div className="mt-4 space-y-4">{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}{!data ? <p>Loading delivery progress…</p> : <><h3 className="text-lg font-bold">{data.reference} · {data.driverName || "Driver pending"} · {data.registration || ""}</h3><p className="text-sm">{data.trackingLive ? "Recent vehicle tracker location" : point ? "Last known location — updates paused or stale" : "Waiting for vehicle tracker data"}{data.lastLocationAt ? ` · Last update ${new Date(data.lastLocationAt).toLocaleTimeString("en-GB", { timeZone: "Europe/London" })}` : ""}</p><Map points={point ? [{ id: bookingId, label: data.registration || data.reference, latitude: point.latitude, longitude: point.longitude, live: !error && data.trackingLive, capturedAt: point.capturedAt, accuracy: point.accuracy }] : []} /><ol className="space-y-3">{data.stops.map(s => <li className={`rounded-xl border p-3 ${s.status === "COMPLETED" ? "border-green-300 bg-green-50" : "bg-white"}`} key={s.id}><p className="font-bold">{s.label} · {s.status === "COMPLETED" ? "Delivered / completed" : s.estimate ? `Estimated arrival ${new Date(s.estimate.arrivalAt).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })}` : "ETA unavailable"}</p><p className="mt-1 text-sm">{s.address}</p><StopTimestamps stop={s} /></li>)}</ol><p className="text-xs text-slate-600">{data.estimateNote}</p>{data.estimateError && <p className="text-sm text-amber-800">{data.estimateError}</p>}</>}</div>;
}
