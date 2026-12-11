"use client";

type Evidence = { photoUrls: string[]; recipientName?: string | null; signatureUrl?: string | null };
type ProofStop = { id: string; label: string; address: string; evidence: Evidence | null };
export type DeliveryProofBooking = {
  reference: string;
  proofGroups?: { number: number; label: string; collection: ProofStop | null; delivery: ProofStop }[];
  driverStops: ProofStop[];
  pod: { recipientName: string | null; signatureUrl: string | null; photoUrl: string | null } | null;
};

function Photos({ urls, label }: { urls: string[]; label: string }) {
  return urls.length ? <div className="mt-2 flex flex-wrap gap-3">{urls.map((url, i) =>
    <a key={url} href={url} target="_blank" rel="noopener noreferrer">
      <img src={url} alt={`${label} ${i + 1}`} className="h-40 max-w-full rounded-lg border bg-white object-contain" />
    </a>)}</div> : <p className="mt-2 text-sm text-slate-600">Not recorded yet.</p>;
}

export default function DeliveryProofSections({ booking }: { booking: DeliveryProofBooking }) {
  const groups = booking.proofGroups || [];
  if (groups.length) return <div className="space-y-5">{groups.map(group =>
    <section key={group.delivery.id} className="rounded-xl border border-slate-300 bg-white p-4">
      <h3 className="text-lg font-bold">{group.label}</h3>
      <div className="mt-4 grid gap-5 sm:grid-cols-2">
        <div><h4 className="font-semibold">Collection point photo</h4><p className="mt-1 text-sm">{group.collection?.address || "Collection not recorded"}</p>
          <Photos urls={group.collection?.evidence?.photoUrls || []} label={`${group.label} collection point`} />
          {groups.filter(g => g.collection?.id && g.collection.id === group.collection?.id).length > 1 && <p className="mt-2 text-xs text-slate-600">Shared collection point for this run.</p>}
        </div>
        <div><h4 className="font-semibold">Delivery point photo</h4><p className="mt-1 text-sm">{group.delivery.address}</p>
          <Photos urls={group.delivery.evidence?.photoUrls || []} label={`${group.label} delivery point`} />
        </div>
      </div>
      <div className="mt-5 border-t pt-4"><h4 className="font-semibold">Recipient name and signature</h4>
        <p className="mt-2 text-sm">{group.delivery.evidence?.recipientName || "Name not recorded yet."}</p>
        {group.delivery.evidence?.signatureUrl ? <img src={group.delivery.evidence.signatureUrl} alt={`${group.label} recipient signature`} className="mt-2 h-28 max-w-full rounded-lg border bg-white object-contain" /> : <p className="mt-2 text-sm text-slate-600">Signature not recorded yet.</p>}
      </div>
    </section>)}</div>;
  // Older completed records remain visible without inventing collection evidence.
  return <div className="space-y-4">{booking.driverStops.map(stop => <section key={stop.id} className="rounded-xl border bg-white p-4"><h3 className="font-bold">{stop.label}</h3><p className="my-2 text-sm">{stop.address}</p><Photos urls={stop.evidence?.photoUrls || []} label={`${stop.label} saved photo`} /><p className="mt-2">{stop.evidence?.recipientName}</p>{stop.evidence?.signatureUrl && <img src={stop.evidence.signatureUrl} alt={`${stop.label} signature`} className="mt-2 h-28 max-w-full border object-contain" />}</section>)}
    {!booking.driverStops.length && (booking.pod ? <section className="rounded-xl border p-4"><h3 className="font-bold">Saved delivery proof</h3><p className="mt-2">{booking.pod.recipientName}</p><Photos urls={[booking.pod.photoUrl, booking.pod.signatureUrl].filter((url): url is string => !!url)} label="Historic delivery evidence" /></section> : <p>No delivery proof has been recorded yet.</p>)}
  </div>;
}
