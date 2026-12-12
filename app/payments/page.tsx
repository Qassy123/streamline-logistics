import { quotePriceBreakdown } from "@/lib/quotePriceBreakdown";
import { notFound } from "next/navigation";
import PaymentActions from "./PaymentActions";
import {
  MapPinned,
  MapPin,
  PoundSterling,
  ReceiptText,
  ShieldCheck,
  Truck,
} from "lucide-react";

type QuoteDetails = {
  id: string;
  status: string;
  userId?: string | null;
  deliveryType: string | null;
  journeyType: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  legalEntity?: string | null;
  companyName?: string | null;
  distanceMiles: string | number | null;
  pricingBreakdown?: unknown;
  basePrice: string | number | null;
  fuelSurcharge: string | number | null;
  adminPrice: string | number | null;
  vatAmount: string | number | null;
  totalPrice: string | number | null;
  vehicleSize: string | null;
  extraDrops: unknown;
};

const BACKEND_API_URL = "https://streamline-logistics-production.up.railway.app/api";

async function getQuote(id: string): Promise<QuoteDetails | null> {
  try {
    const response = await fetch(`${BACKEND_API_URL}/quotes/${id}`, {
      cache: "no-store",
    });

    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Failed to fetch quote");

    return response.json();
  } catch (error) {
    console.error("Payment quote fetch error:", error);
    return null;
  }
}

function formatMoney(value: string | number | null) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
  }).format(Number(value || 0));
}

function formatValue(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return "Not provided";
  return String(value);
}

function formatExtraDrops(extraDrops: unknown) {
  if (!extraDrops) return [];

  if (Array.isArray(extraDrops)) return extraDrops;

  if (typeof extraDrops === "string") {
    try {
      const parsed = JSON.parse(extraDrops);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function calculateExtraStopsPrice(quote: QuoteDetails) { return quotePriceBreakdown(quote).extraStopsPrice; }
function calculateMileageRate(quote: QuoteDetails) { return quotePriceBreakdown(quote).mileageRate; }

export default async function PaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    quoteId?: string;
    adminCheckout?: string;
  }>;
}) {
  const { quoteId, adminCheckout } = await searchParams;

  if (!quoteId) return (
    <main className="min-h-screen bg-[#F4F8FF] px-4 py-10 text-[#071D49] sm:px-6">
      <div className="mx-auto max-w-5xl overflow-hidden rounded-3xl border border-[#D7E6FF] bg-white shadow-xl shadow-black/5">
        <header className="bg-[linear-gradient(135deg,_#020B1F_0%,_#071D49_55%,_#006CFF_100%)] p-6 text-white sm:p-10">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#7FB5FF]">Payments</p>
          <h1 className="mt-3 text-3xl font-bold sm:text-5xl">Paying for your delivery</h1>
          <p className="mt-4 max-w-2xl leading-7 text-white/85">Find out when to pay, where to find your invoice and how to contact us about a payment.</p>
        </header>
        <div className="grid gap-6 p-6 sm:p-10">
          <div className="grid gap-5 md:grid-cols-2">
            <section className="rounded-2xl border border-[#D7E6FF] bg-[#F4F8FF] p-6">
              <h2 className="text-xl font-bold">Business bookings</h2>
              <p className="mt-3 leading-7">Pay securely through the checkout attached to your quote before your booking is confirmed. A paid invoice is generated after successful payment and is available in your account.</p>
              <a className="mt-5 inline-block rounded-full bg-[#006CFF] px-5 py-3 font-bold text-white" href="/quote">Get a quote</a>
            </section>
            <section className="rounded-2xl border border-[#D7E6FF] bg-[#F4F8FF] p-6">
              <h2 className="text-xl font-bold">Approved Trade accounts</h2>
              <p className="mt-3 leading-7">Eligible completed bookings from the previous calendar month are invoiced on the 1st, with payment due by the 15th of the same month.</p>
              <p className="mt-3 leading-7">For example, November bookings are invoiced on 1 December and payable by 15 December. Use the bank details and invoice reference shown on your invoice.</p>
            </section>
          </div>
          <section className="rounded-2xl border border-[#D7E6FF] p-6">
            <h2 className="text-xl font-bold">Invoices and payment queries</h2>
            <p className="mt-3 leading-7">View invoices and recorded payments in your <a className="font-bold text-[#006CFF] underline" href="/dashboard/invoices">customer account</a>. Check the invoice reference and amount before making a bank transfer.</p>
            <p className="mt-3 leading-7">For help with payments or refunds, <a className="font-bold text-[#006CFF] underline" href="/contact">contact our team</a> or call <a className="font-bold text-[#006CFF] underline" href="tel:07301827224">07301827224</a>. Have your booking or invoice reference ready.</p>
          </section>
        </div>
      </div>
    </main>
  );

  const quote = await getQuote(quoteId);

  if (!quote) notFound();

  const businessName = quote.legalEntity || quote.companyName || "Not provided";
  const extraDrops = formatExtraDrops(quote.extraDrops);
  const extraStopsPrice = calculateExtraStopsPrice(quote);
  const { shiftHours } = quotePriceBreakdown(quote);
  const mileageRate = calculateMileageRate(quote);

  return (
    <main className="min-h-screen bg-[#F4F8FF] px-3 py-6 text-[#071D49] sm:px-6 sm:py-12">
      <div className="mx-auto max-w-7xl">
        <section className="overflow-hidden rounded-[1.5rem] border border-[#D7E6FF] bg-white shadow-2xl shadow-black/10 sm:rounded-[2rem]">
          <div className="bg-[linear-gradient(135deg,_#020B1F_0%,_#071D49_55%,_#006CFF_100%)] p-5 text-white sm:p-8">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#2D8CFF] sm:text-sm sm:tracking-[0.24em]">
              Secure payment
            </p>

            <div className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h1 className="text-4xl font-bold md:text-6xl">
                  {formatMoney(quote.totalPrice)}
                </h1>

                <p className="mt-3 break-words text-xs text-white/70 sm:text-sm">
                  Quote reference: {quote.id}
                </p>
              </div>

              <div className="w-fit rounded-full border border-[#2D8CFF]/40 bg-[#006CFF]/15 px-4 py-2 text-xs font-bold text-white sm:px-5 sm:text-sm">
                Quote ready for secure payment
              </div>
            </div>
          </div>

          <div className="grid gap-5 bg-white p-4 text-[#071D49] lg:grid-cols-[1fr_0.85fr] lg:gap-8 lg:p-8">
            <section className="grid gap-5 lg:gap-6">
              <div className="rounded-2xl border border-[#D7E6FF] bg-[#F4F8FF] p-4 shadow-lg shadow-black/5 sm:p-5">
                <h2 className="text-lg font-bold sm:text-xl">
                  Payment summary
                </h2>

                <p className="mt-2 text-sm leading-6 text-slate-600">
                  Review the booking details before continuing to secure payment.
                </p>

                <div className="mt-5 grid gap-3">
                  <SummaryRow label="Customer" value={quote.customerName} />
                  <SummaryRow label="Business" value={businessName} />
                  <SummaryRow label="Email" value={quote.customerEmail} />
                  <SummaryRow label="Delivery type" value={quote.deliveryType} />
                  <SummaryRow label="Journey type" value={quote.journeyType} />
                </div>
              </div>
            </section>

            <aside className="h-fit rounded-3xl border border-[#D7E6FF] bg-[#F4F8FF] p-4 shadow-2xl shadow-black/10 sm:p-6 lg:sticky lg:top-28">
              <div className="mb-5 flex items-center gap-3">
                <ReceiptText className="shrink-0 text-[#006CFF]" size={24} />
                <h2 className="text-lg font-bold sm:text-xl">
                  Price breakdown
                </h2>
              </div>

              <div className="grid gap-3">
                <PriceBreakdownRow
                  icon={<Truck size={22} />}
                  iconClassName="text-violet-600"
                  label={shiftHours ? `${shiftHours}-hour Shift Fare` : `Base Fare (${formatValue(quote.vehicleSize)})`}
                  detail=""
                  value={formatMoney(quote.basePrice)}
                />

                {!shiftHours && (
                  <PriceBreakdownRow
                    icon={<MapPinned size={22} />}
                    iconClassName="text-[#006CFF]"
                    label="Mileage"
                    detail={`(${Number(quote.distanceMiles ?? 0).toFixed(1)} mi × ${formatMoney(mileageRate)})`}
                    value={formatMoney(quotePriceBreakdown(quote).mileagePrice)}
                  />
                )}

                <PriceBreakdownRow
                  icon={<MapPin size={22} />}
                  iconClassName="text-orange-500"
                  label="Extra Stops"
                  detail={`(${extraDrops.length})`}
                  value={formatMoney(extraStopsPrice)}
                />

                <PriceBreakdownRow
                  icon={<ReceiptText size={22} />}
                  iconClassName="text-slate-600"
                  label="Subtotal"
                  detail="(ex VAT)"
                  value={formatMoney(quote.adminPrice)}
                />

                <PriceBreakdownRow
                  icon={<ReceiptText size={22} />}
                  iconClassName="text-pink-600"
                  label="VAT"
                  detail="@20%"
                  value={formatMoney(quote.vatAmount)}
                />

                <div className="mt-3 rounded-3xl bg-[linear-gradient(135deg,_#020B1F_0%,_#071D49_55%,_#006CFF_100%)] p-5 text-white shadow-xl shadow-[#071D49]/20">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#006CFF] text-white">
                        <PoundSterling size={22} />
                      </span>
                      <p className="text-lg font-bold">Total Inc VAT</p>
                    </div>
                    <p className="text-2xl font-bold sm:text-3xl">
                      {formatMoney(quote.totalPrice)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-5 grid gap-3 rounded-3xl border border-[#D7E6FF] bg-white p-5">
                {[
                  "Secure online payment",
                  "VAT invoice provided",
                  "Business booking reference included",
                ].map((item) => (
                  <div
                    key={item}
                    className="flex items-center gap-3 text-sm font-bold text-[#071D49]"
                  >
                    <ShieldCheck size={18} className="text-[#006CFF]" />
                    {item}
                  </div>
                ))}
              </div>

              <PaymentActions
                adminCheckout={adminCheckout === "1"}
                quoteId={quote.id}
                totalPrice={Number(quote.totalPrice || 0)}
              />
            </aside>
          </div>
        </section>
      </div>
    </main>
  );
}

function SummaryRow({
  label,
  value,
}: {
  label: string;
  value: string | number | null | undefined;
}) {
  return (
    <div className="grid gap-2 rounded-2xl border border-[#D7E6FF] bg-white p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
      <p className="text-sm font-semibold text-slate-600">{label}</p>
      <p className="break-words text-left text-sm font-bold text-[#071D49] sm:text-right">
        {formatValue(value)}
      </p>
    </div>
  );
}

function PriceBreakdownRow({
  icon,
  iconClassName,
  label,
  detail,
  value,
}: {
  icon: React.ReactNode;
  iconClassName: string;
  label: string;
  detail: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#D7E6FF] bg-white p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className={`shrink-0 ${iconClassName}`}>{icon}</span>
        <p className="min-w-0 text-sm font-bold text-[#071D49]">
          {label}
          {detail && (
            <span className="ml-1 font-semibold text-slate-600">
              {detail}
            </span>
          )}
        </p>
      </div>

      <p className="shrink-0 text-sm font-bold text-[#071D49]">{value}</p>
    </div>
  );
}
