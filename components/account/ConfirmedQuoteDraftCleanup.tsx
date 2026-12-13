"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { clearPaidQuoteDraft } from "@/lib/quoteDraftCompletion";
export default function ConfirmedQuoteDraftCleanup({ quoteId, returnTo }: { quoteId: string; returnTo?: string }) {
  const router = useRouter();
  useEffect(() => { clearPaidQuoteDraft(quoteId); if (returnTo) router.replace(returnTo); }, [quoteId, returnTo, router]);
  return returnTo ? <p role="status" className="p-6 text-center">Booking confirmed. Returning to Existing Bookings…</p> : null;
}
