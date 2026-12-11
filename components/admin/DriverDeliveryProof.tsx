"use client";
import { useCallback, useEffect, useState } from "react";
import DeliveryProofSections, { type DeliveryProofBooking } from "@/components/DeliveryProofSections";
import { officeRequest as request, officeButton as button, officeInput as input } from "@/lib/driverOffice";
import { OfficeField, OfficeMessage, OfficeModal } from "./DriverOfficeProfiles";

type Row = { id: string; reference: string; status: string; user: { companyName: string | null; name: string } | null };
export default function DriverDeliveryProof() {
  const [q, setQ] = useState(""), [page, setPage] = useState(1), [pages, setPages] = useState(1), [rows, setRows] = useState<Row[]>([]), [proof, setProof] = useState<DeliveryProofBooking | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const close = useCallback(() => setProof(null), []);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => { setLoading(true); void request<{ bookings: Row[]; pages: number }>(`/proof?q=${encodeURIComponent(q)}&page=${page}`, undefined, "POST", abort.signal).then(r => { if (!abort.signal.aborted) { setRows(r.bookings); setPages(r.pages); setError(""); } }).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); }); }, 200);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [q, page]);
  async function open(id: string) { setBusy(true); try { const r = await request<{ booking: DeliveryProofBooking }>(`/evidence/${id}`); setProof(r.booking); } catch (e) { setError((e as Error).message); } finally { setBusy(false); } }
  return <><h1 className="mb-4 text-2xl font-bold">Delivery proof</h1><p className="mb-4 text-sm">Collection photos and delivery photos, names and signatures, grouped by drop. Proof appears as the driver saves it.</p><OfficeField label="Search reference or customer"><input className={input} value={q} onChange={e => { setQ(e.target.value); setPage(1); }} /></OfficeField><OfficeMessage error={error} />{loading && <p role="status" className="mt-4">Loading delivery proof…</p>}<div className="mt-4 space-y-3">{rows.map(row => <article key={row.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white p-4"><div><h2 className="font-bold">{row.reference} · {row.user?.companyName || row.user?.name || "Customer"}</h2><p className="mt-1 text-sm">{row.status === "COMPLETED" ? "Completed" : "In progress"}</p></div><button className={button} disabled={busy} onClick={() => void open(row.id)}>View delivery proof</button></article>)}</div>{!loading && !rows.length && !error && <p className="mt-4">No saved delivery proof found.</p>}<div className="my-4 flex items-center gap-3"><button className={button} disabled={loading || page <= 1} onClick={() => setPage(n => n - 1)}>Previous</button><span>Page {page} of {pages}</span><button className={button} disabled={loading || page >= pages} onClick={() => setPage(n => n + 1)}>Next</button></div>{proof && <OfficeModal title={`Delivery proof · ${proof.reference}`} close={close}><DeliveryProofSections booking={proof} /><button className={button + " mt-4"} onClick={() => window.print()}>Print delivery proof</button></OfficeModal>}</>;
}
