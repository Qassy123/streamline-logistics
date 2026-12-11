"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import DeliveryProofSections, { type DeliveryProofBooking } from "@/components/DeliveryProofSections";

export default function CustomerBookingProofPage() {
  const { id } = useParams<{ id: string }>();
  return <BookingDeliveryProof key={id} id={id} />;
}

function BookingDeliveryProof({ id }: { id: string }) {
  const [proof, setProof] = useState<DeliveryProofBooking | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const base = process.env.NEXT_PUBLIC_API_BASE_URL || process.env.NEXT_PUBLIC_API_URL || "https://streamline-logistics-production.up.railway.app";
    void fetch(`${base}/api/bookings/me/${encodeURIComponent(id)}/delivery-proof`, { headers: { Authorization: `Bearer ${localStorage.getItem("streamline_auth_token") || ""}` }, cache: "no-store", signal: abort.signal }).then(async response => { const r = await response.json(); if (!response.ok) throw new Error(r.error || "Unable to load delivery proof."); if (!abort.signal.aborted) setProof(r.booking); }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [id]);
  return <main className="mx-auto min-h-screen max-w-5xl space-y-5 px-4 py-8 text-[#071D49]">
    <Link className="inline-block min-h-11 py-3 font-bold underline" href="/dashboard/bookings?section=COMPLETED">← Completed bookings</Link>
    <h1 className="text-2xl font-bold">Delivery info + POD{proof ? ` · ${proof.reference}` : ""}</h1>
    {error ? <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-800">{error}</p> : !proof ? <p role="status">Loading saved delivery proof…</p> : <><DeliveryProofSections booking={proof} /><button className="min-h-11 rounded-lg border px-4 font-semibold" onClick={() => window.print()}>Print delivery proof</button></>}
  </main>;
}
