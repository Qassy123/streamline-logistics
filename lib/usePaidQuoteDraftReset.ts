"use client";
import { useEffect } from "react";
import { paidDraftMarkerKey } from "./quoteDraftCompletion";
// A browser Back restoration can keep an old form in memory even after its storage was cleared.
export function usePaidQuoteDraftReset(draftKey: string) {
  useEffect(() => {
    let before: string | null;
    try { before = window.localStorage.getItem(paidDraftMarkerKey(draftKey)); } catch { return; }
    const check = () => {
      try {
        const after = window.localStorage.getItem(paidDraftMarkerKey(draftKey));
        if (after && after !== before && window.localStorage.getItem(draftKey) === null) {
          before = after;
          window.location.reload();
        }
      } catch { /* A blocked storage area must not interrupt the quote form. */ }
    };
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    return () => { window.removeEventListener("pageshow", check); window.removeEventListener("focus", check); };
  }, [draftKey]);
}
