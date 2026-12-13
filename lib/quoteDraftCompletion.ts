// Bind a quote to its own saved form. Payment confirmation may clear only that snapshot.
export const paidDraftMarkerKey = (draftKey: string) => "streamline_paid_quote_draft_" + draftKey;
const bindingKey = (quoteId: string) => "streamline_quote_draft_binding_" + quoteId;
export function rememberQuoteDraft(quoteId: string, draftKey = "streamline_quote_form_draft", routeKey = "streamline_saved_route_prefill") {
  if (!quoteId || typeof window === "undefined") return;
  try {
    const draft = window.localStorage.getItem(draftKey);
    if (draft !== null) window.localStorage.setItem(bindingKey(quoteId), JSON.stringify({ draftKey, routeKey, draft, route: window.localStorage.getItem(routeKey) }));
  } catch { /* Booking and payment must remain usable when browser storage is unavailable. */ }
}
export function clearPaidQuoteDraft(quoteId: string) {
  if (!quoteId || typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(bindingKey(quoteId)); if (!raw) return;
    const saved = JSON.parse(raw) as { draftKey: string; routeKey: string; draft: string; route: string | null };
    if (!/^streamline_(?:admin_)?quote_form_draft(?:_|$)/.test(saved.draftKey) || !/^streamline_(?:admin_)?saved_route_prefill(?:_|$)/.test(saved.routeKey)) return;
    // A different, newer draft must survive paying an earlier quote.
    if (window.localStorage.getItem(saved.draftKey) === saved.draft) {
      window.localStorage.removeItem(saved.draftKey);
      if (window.localStorage.getItem(saved.routeKey) === saved.route) window.localStorage.removeItem(saved.routeKey);
      window.localStorage.setItem(paidDraftMarkerKey(saved.draftKey), `${Date.now()}:${quoteId}`);
    }
    window.localStorage.removeItem(bindingKey(quoteId));
  } catch { /* Clearing a draft must never prevent showing a confirmed booking. */ }
}
