"use client";
import { useEffect, useRef, useState } from "react";
import { adminFetch } from "@/lib/adminFetch";
type Category = "BUSINESS" | "TRADE" | "COMMERCIAL";
type Customer = { id: string; name: string; email: string; accountNumber: string | null; category: Category };
type Template = { key: string; label: string; context: "none" | "invoice" | "booking" | "quote" | "statement"; categories: Category[] };
type Invoice = { id: string; invoiceNumber: string; status: string; balance: string; commercialPeriod: string | null; dueDate: string | null };
type History = { senderName: string; id: string; subject: string; recipient: string; status: string; lastError: string | null; createdAt: string; sentAt: string | null };
type Context = { customerId: string; invoices: Invoice[]; bookings: { id: string; reference: string; status: string; collectionDate: string }[]; quotes: { id: string; status: string; totalPrice: string }[]; history: History[] };
type Draft = { senderName: string; subject: string; body: string; recipient: string; from: string; contextRevision: string; attachment: string | null };
type Enquiry = { id: string; name: string; email: string; phone: string | null; service: string | null; pickup: string | null; delivery: string | null; message: string; createdAt: string };
const input = "mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100";
const button = "min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold disabled:opacity-50";
const label = (category: Category) => ({ BUSINESS: "Business", TRADE: "Trade", COMMERCIAL: "Commercial" })[category];
const ukDay = (value: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" }).format(new Date(value));
const date = (value: string) => new Date(value).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" });
async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await adminFetch("/api/admin/emails" + path, body === undefined ? { signal } : { method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null); if (!response.ok || !result) throw new Error(result?.error || "Unable to load customer emails."); return result as T;
}
export default function CustomerEmailsPage() {
  const [catalog, setCatalog] = useState<{ customers: Customer[]; templates: Template[]; canSend: boolean } | null>(null);
  const [category, setCategory] = useState(""), [customerId, setCustomerId] = useState(""), [templateKey, setTemplateKey] = useState("");
  const [context, setContext] = useState<Context | null>(null), [invoiceId, setInvoiceId] = useState(""), [bookingId, setBookingId] = useState(""), [quoteId, setQuoteId] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null), [generating, setGenerating] = useState(false), [sending, setSending] = useState(false), [sent, setSent] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [regenerate, setRegenerate] = useState(0);
  const [enquiries, setEnquiries] = useState<{ enquiries: Enquiry[]; total: number; pages: number } | null>(null), [enquiryPage, setEnquiryPage] = useState(1), [enquiryError, setEnquiryError] = useState("");
  const restoredSelection = useRef<string | null>(null), latestCustomer = useRef(""), resumeGeneration = useRef(0);
  const sendingNow = useRef(false), sendRequest = useRef<{ key: string; id: string } | null>(null);
  const customer = catalog?.customers.find(c => c.id === customerId), template = catalog?.templates.find(t => t.key === templateKey);
  const ready = !!context && context.customerId === customerId;
  const outstanding = ready ? context.invoices.filter(i => i.status !== "DRAFT" && i.status !== "PAID" && Number(i.balance) > 0) : [];
  const outstandingTotal = outstanding.reduce((sum, i) => sum + Math.round(Number(i.balance) * 100), 0) / 100;
  useEffect(() => { const abort = new AbortController(); void api<typeof catalog>("", undefined, abort.signal).then(r => { if (!abort.signal.aborted) setCatalog(r); }).catch(e => { if (!abort.signal.aborted) setError(e.message); }); return () => abort.abort(); }, []);
  useEffect(() => {
    if (!customerId) return;
    const abort = new AbortController();
    void api<Omit<Context, "customerId">>(`/customers/${encodeURIComponent(customerId)}`, undefined, abort.signal).then(r => {
      if (abort.signal.aborted) return;
      const outstanding = r.invoices.filter(i => i.status !== "DRAFT" && i.status !== "PAID" && Number(i.balance) > 0);
      setContext({ ...r, customerId }); setInvoiceId(outstanding[0]?.id || r.invoices.find(i => i.status !== "DRAFT")?.id || r.invoices[0]?.id || ""); setBookingId(r.bookings[0]?.id || ""); setQuoteId(r.quotes[0]?.id || "");
      setTemplateKey(outstanding.length > 1 ? "statement" : outstanding.length === 1 ? "invoice_reminder" : "custom");
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [customerId]);
  const relevantInvoice = template?.context === "invoice" ? invoiceId : "", relevantBooking = template?.context === "booking" ? bookingId : "", relevantQuote = template?.context === "quote" ? quoteId : "";
  useEffect(() => {
    if (!customerId || !templateKey || !ready || !catalog?.canSend) return;
    const selectionKey = [customerId, templateKey, relevantInvoice, relevantBooking, relevantQuote].join("|");
    if (restoredSelection.current === selectionKey) { restoredSelection.current = null; return; }
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      setGenerating(true); setDraft(null); setError(""); setMessage(""); setSent(false);
      void api<Draft>("/preview", { customerId, templateKey, invoiceId: relevantInvoice || undefined, bookingId: relevantBooking || undefined, quoteId: relevantQuote || undefined }, abort.signal).then(r => { if (!abort.signal.aborted) setDraft(r); }).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { window.clearTimeout(timeout); if (!abort.signal.aborted) setGenerating(false); });
    }, 200);
    const timeout = window.setTimeout(() => { if (!abort.signal.aborted) { abort.abort(); setGenerating(false); setError("Email preparation timed out. Click Regenerate email to retry."); } }, 30000);
    return () => { abort.abort(); window.clearTimeout(timer); window.clearTimeout(timeout); };
  }, [customerId, templateKey, ready, catalog?.canSend, relevantInvoice, relevantBooking, relevantQuote, regenerate]);
  useEffect(() => {
    const abort = new AbortController(); void api<{ enquiries: Enquiry[]; total: number; pages: number }>(`/enquiries?page=${enquiryPage}`, undefined, abort.signal).then(r => { if (!abort.signal.aborted) { setEnquiries(r); setEnquiryError(""); } }).catch(e => { if (!abort.signal.aborted) setEnquiryError(e.message); }); return () => abort.abort();
  }, [enquiryPage]);
  function clearDraft() { resumeGeneration.current++; restoredSelection.current = null; setGenerating(false); setDraft(null); setSent(false); setMessage(""); setError(""); }
  function chooseCustomer(id: string) { latestCustomer.current = id; clearDraft(); setContext(null); setCustomerId(id); setTemplateKey(""); setInvoiceId(""); setBookingId(""); setQuoteId(""); }
  function chooseTemplate(key: string) {
    clearDraft(); setTemplateKey(key);
    if (!context) return;
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/London" }).format(new Date());
    const preferred = context.invoices.find(i => key === "payment_received" ? i.status === "PAID" : key === "weekly_invoice" ? i.commercialPeriod?.length === 10 && i.status !== "DRAFT" : key === "monthly_invoice" ? i.commercialPeriod?.length === 7 && i.status !== "DRAFT" : key === "invoice_overdue" ? Number(i.balance) > 0 && !!i.dueDate && ukDay(i.dueDate) < today : key === "invoice_due_today" ? Number(i.balance) > 0 && !!i.dueDate && ukDay(i.dueDate) === today : key === "invoice_reminder" ? Number(i.balance) > 0 && i.status !== "DRAFT" : i.status !== "DRAFT");
    if (preferred) setInvoiceId(preferred.id);
    const booking = context.bookings.find(b => key === "booking_cancelled" ? b.status === "CANCELLED" : ["pod", "delivery_completed"].includes(key) ? b.status === "COMPLETED" : ["CONFIRMED", "ASSIGNED", "IN_PROGRESS", "COMPLETED"].includes(b.status));
    if (booking) setBookingId(booking.id);
  }
  async function resumeSaved(id: string) {
    if (sendingNow.current) return;
    setError(""); setMessage("");
    const generation = ++resumeGeneration.current;
    try {
      const saved = await api<{ requestId: string; customerId: string; templateKey: string; invoiceId: string | null; bookingId: string | null; quoteId: string | null; draft: Draft }>(`/messages/${encodeURIComponent(id)}`);
      if (saved.customerId !== latestCustomer.current || generation !== resumeGeneration.current) return;
      const definition = catalog?.templates.find(t => t.key === saved.templateKey); if (!definition) throw new Error("This email category is not available for your account.");
      const ids = { invoiceId: definition.context === "invoice" ? saved.invoiceId || undefined : undefined, bookingId: definition.context === "booking" ? saved.bookingId || undefined : undefined, quoteId: definition.context === "quote" ? saved.quoteId || undefined : undefined };
      restoredSelection.current = [customerId, saved.templateKey, ids.invoiceId || "", ids.bookingId || "", ids.quoteId || ""].join("|");
      const content = { customerId, templateKey: saved.templateKey, ...ids, contextRevision: saved.draft.contextRevision, subject: saved.draft.subject, body: saved.draft.body };
      sendRequest.current = { key: JSON.stringify(content), id: saved.requestId };
      setTemplateKey(saved.templateKey); setInvoiceId(ids.invoiceId || ""); setBookingId(ids.bookingId || ""); setQuoteId(ids.quoteId || ""); setDraft(saved.draft); setSent(false); setGenerating(false);
      setMessage("Saved send attempt loaded with its original sender details. Click Send email without editing to retry the same delivery request.");
    } catch (e) { if (generation === resumeGeneration.current && latestCustomer.current === customerId) setError((e as Error).message); }
  }
  async function send() {
    if (!draft || !template || !customer || generating || sendingNow.current || sent) return;
    sendingNow.current = true; setSending(true); setError(""); setMessage("");
    const content = { customerId, templateKey, invoiceId: relevantInvoice || undefined, bookingId: relevantBooking || undefined, quoteId: relevantQuote || undefined, contextRevision: draft.contextRevision, subject: draft.subject, body: draft.body };
    const key = JSON.stringify(content); if (sendRequest.current?.key !== key) sendRequest.current = { key, id: crypto.randomUUID() };
    try {
      await api("/send", { ...content, requestId: sendRequest.current.id }); setSent(true); setMessage(`Email sent to ${draft.recipient}.`);
    } catch (e) { setError((e as Error).message); }
    finally {
      sendingNow.current = false; setSending(false);
      void api<Omit<Context, "customerId">>(`/customers/${encodeURIComponent(customerId)}`).then(r => setContext(current => current?.customerId === customerId ? { ...r, customerId } : current)).catch(() => {});
    }
  }
  return <main className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6"><header><h1 className="text-2xl font-bold">Emails</h1><p className="mt-2 text-sm text-slate-600">Choose an account and email category. Review or edit the prepared email, then click Send email.</p><p className="mt-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm">Only booking confirmations, booking payment emails and Trade account decisions send automatically. Sign-in help and password setup emails still send when explicitly requested.</p></header>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}{message && <p role="status" className="rounded-xl bg-green-50 p-3 text-green-900">{message}</p>}
    {!catalog ? <p role="status">Loading customer email options…</p> : <>
      {!catalog.canSend && <p className="rounded-xl bg-amber-50 p-3 text-sm">Your account has read-only access. You can review email history but cannot send messages.</p>}
      <fieldset disabled={sending} className="grid gap-4 rounded-2xl border bg-white p-5 sm:grid-cols-2">
        <label className="text-sm font-bold">Account category<select aria-label="Account category" className={input} value={category} onChange={e => { setCategory(e.target.value); chooseCustomer(""); }}><option value="">All account categories</option>{(["TRADE", "BUSINESS", "COMMERCIAL"] as const).map(c => <option key={c} value={c}>{label(c)}</option>)}</select></label>
        <label className="text-sm font-bold">Customer<select aria-label="Customer" className={input} value={customerId} onChange={e => chooseCustomer(e.target.value)}><option value="">Select customer</option>{catalog.customers.filter(c => !category || c.category === category).map(c => <option key={c.id} value={c.id}>{c.name}{c.accountNumber ? ` (${c.accountNumber})` : ""} · {label(c.category)}</option>)}</select></label>
        <label className="text-sm font-bold">Email category<select aria-label="Email category" className={input} disabled={!customer || !ready || !catalog.canSend} value={templateKey} onChange={e => chooseTemplate(e.target.value)}><option value="">Select email category</option>{catalog.templates.filter(t => customer && t.categories.includes(customer.category)).map(t => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
        {template?.context === "invoice" && <label className="text-sm font-bold">Invoice<select aria-label="Invoice" className={input} value={invoiceId} onChange={e => { clearDraft(); setInvoiceId(e.target.value); }}><option value="">Select invoice</option>{context?.invoices.map(i => <option key={i.id} value={i.id}>{i.invoiceNumber} · {i.status} · balance £{Number(i.balance).toFixed(2)}</option>)}</select></label>}
        {template?.context === "booking" && <label className="text-sm font-bold">Booking / shift<select aria-label="Booking / shift" className={input} value={bookingId} onChange={e => { clearDraft(); setBookingId(e.target.value); }}><option value="">Select booking</option>{context?.bookings.map(b => <option key={b.id} value={b.id}>{b.reference} · {b.status} · {date(b.collectionDate)}</option>)}</select></label>}
        {template?.context === "quote" && <label className="text-sm font-bold">Quote<select aria-label="Quote" className={input} value={quoteId} onChange={e => { clearDraft(); setQuoteId(e.target.value); }}><option value="">Select quote</option>{context?.quotes.map(q => <option key={q.id} value={q.id}>{q.id} · {q.status} · £{Number(q.totalPrice).toFixed(2)}</option>)}</select></label>}
      </fieldset>
      {ready && catalog.templates.some(t => t.key === "invoice_reminder") && <section className={`rounded-xl border p-4 text-sm ${outstanding.length ? "border-amber-300 bg-amber-50" : "border-green-200 bg-green-50"}`}><h2 className="text-base font-bold">{outstanding.length ? `Outstanding issued invoices: £${outstandingTotal.toFixed(2)} (${outstanding.length})` : "No outstanding issued invoices"}</h2>{outstanding.length > 0 && <ul className="mt-2 space-y-1">{outstanding.map(i => <li key={i.id}>{i.invoiceNumber} · £{Number(i.balance).toFixed(2)} outstanding</li>)}</ul>}</section>}
      {generating && <p role="status">Preparing your email…</p>}
      {customer && template && <section className="space-y-4 rounded-2xl border bg-white p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-base font-bold">{label(customer.category)} account email</h2><button className={button} disabled={sending || generating || !catalog.canSend} onClick={() => { clearDraft(); setRegenerate(n => n + 1); }}>Regenerate email</button></div>
        {draft && <><div className="rounded-xl bg-[#020B1F] p-5"><img src="/email-logo.png" alt="Streamline Logistics Group" className="mx-auto" style={{ width: 320, height: 80, maxWidth: "100%", objectFit: "cover" }} /></div><dl className="grid gap-3 text-sm sm:grid-cols-2"><div><dt className="font-bold">To</dt><dd className="break-all">{draft.recipient}</dd></div><div><dt className="font-bold">From</dt><dd className="break-words">{draft.from}</dd></div></dl><p className="text-sm">The branded email includes your company logo and footer, signed <strong>Sent by {draft.senderName}</strong>.</p>{draft.attachment && <p className="rounded-lg bg-slate-50 p-3 text-sm">PDF attachment: {draft.attachment}</p>}
          <label className="block text-sm font-bold">Subject<input aria-label="Subject" className={input} disabled={sending} value={draft.subject} maxLength={200} onChange={e => { resumeGeneration.current++; setDraft({ ...draft, subject: e.target.value }); setSent(false); setMessage(""); }} /></label>
          <label className="block text-sm font-bold">Message<textarea aria-label="Message" className={input + " min-h-72 font-normal"} disabled={sending} rows={14} maxLength={30000} value={draft.body} onChange={e => { resumeGeneration.current++; setDraft({ ...draft, body: e.target.value }); setSent(false); setMessage(""); }} /></label>
          <p className="text-xs text-slate-600">Changing the customer, category or linked record replaces the prepared text. Nothing is sent until you click Send email.</p>
          <button className="min-h-11 rounded-xl bg-[#006CFF] px-5 py-3 font-bold text-white disabled:opacity-50" disabled={sending || generating || sent || !draft.subject.trim() || !draft.body.trim() || !catalog.canSend} onClick={() => void send()}>{sending ? "Sending…" : sent ? "Sent" : "Send email"}</button>
        </>}
      </section>}
      {ready && <section className="rounded-2xl border bg-white p-5"><h2 className="text-base font-bold">Recent manual email history</h2><p className="mt-1 text-xs text-slate-500">Latest 50 messages for this customer.</p><div className="mt-3 space-y-3">{context.history.length ? context.history.map(h => <article key={h.id} className="rounded-xl border p-3 text-sm"><p className="font-bold">{h.subject}</p><p className="mt-1">Sent by {h.senderName}</p><p className="mt-1">{h.recipient} · {date(h.sentAt || h.createdAt)}</p><p className={`mt-1 font-semibold ${h.status === "SENT" ? "text-green-700" : h.status === "FAILED" ? "text-red-700" : "text-amber-800"}`}>{h.status === "UNKNOWN" ? "Delivery not confirmed" : h.status === "SENDING" ? "Sending / awaiting confirmation" : h.status}</p>{h.lastError && <p className="mt-1 text-red-800">{h.lastError}</p>}{h.status !== "SENT" && catalog.canSend && <button className={button + " mt-2"} disabled={sending} onClick={() => void resumeSaved(h.id)}>Resume saved send attempt</button>}</article>) : <p className="text-sm text-slate-600">No manual emails sent for this customer yet.</p>}</div></section>}
    </>}
    <details className="rounded-2xl border bg-white p-5"><summary className="cursor-pointer font-bold">Website enquiries{enquiries ? ` (${enquiries.total})` : ""}</summary><p className="mt-3 text-sm text-slate-600">Saved website enquiries. No automatic acknowledgement emails are sent.</p>{enquiryError && <p role="alert" className="mt-3 text-red-700">{enquiryError}</p>}<div className="mt-4 space-y-3">{enquiries?.enquiries.map(e => <article key={e.id} className="space-y-2 rounded-xl border p-4 text-sm"><h3 className="font-bold">{e.name} · {date(e.createdAt)}</h3><p><a className="underline" href={`mailto:${encodeURIComponent(e.email)}`}>{e.email}</a>{e.phone ? ` · ${e.phone}` : ""}</p>{e.service && <p>Service: {e.service}</p>}{e.pickup && <p>Collection: {e.pickup}</p>}{e.delivery && <p>Delivery: {e.delivery}</p>}<p className="whitespace-pre-wrap">{e.message}</p></article>)}{enquiries?.total === 0 && <p className="text-sm">No saved website enquiries yet.</p>}</div>{enquiries && enquiries.pages > 1 && <div className="mt-4 flex items-center gap-3"><button className={button} disabled={enquiryPage <= 1} onClick={() => setEnquiryPage(n => n - 1)}>Previous</button><span>Page {enquiryPage} of {enquiries.pages}</span><button className={button} disabled={enquiryPage >= enquiries.pages} onClick={() => setEnquiryPage(n => n + 1)}>Next</button></div>}</details>
  </main>;
}
