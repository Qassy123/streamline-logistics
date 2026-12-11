"use client";
import Link from "next/link";

export default function CustomerDeliveryProof({ bookingId }: { bookingId: string }) {
  return <Link href={`/dashboard/bookings/${encodeURIComponent(bookingId)}/delivery-proof`} className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-green-700 bg-green-50 px-4 py-2 text-sm font-bold text-green-900">Delivery info + POD</Link>;
}
