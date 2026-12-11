type ProofStop = { id: string; type: string; label: string; address: string; status?: string; evidence?: { photoUrls: string[]; recipientName?: string | null; signatureUrl?: string | null; reviewStatus?: string; receivedAt?: Date | null } | null };

export function deliveryProofGroups(stops: ProofStop[]) {
  let collection: ProofStop | null = null;
  const groups = [];
  for (const stop of stops) {
    if (stop.type === "COLLECTION") { collection = stop; continue; }
    groups.push({ number: groups.length + 1, label: stop.type === "RETURN" ? "Return delivery" : `Drop ${groups.length + 1}`, collection, delivery: stop });
  }
  return groups;
}
export function deliveryProofMissing(stops: ProofStop[]) {
  const missing: string[] = [];
  const groups = deliveryProofGroups(stops);
  if (!groups.length) return ["Collection and delivery stops must be set by the office."];
  for (const group of groups) {
    if (!group.collection?.evidence?.photoUrls.some(Boolean)) missing.push(`${group.label}: collection photo required.`);
    if (!group.delivery.evidence?.photoUrls.some(Boolean)) missing.push(`${group.label}: delivery photo required.`);
    if (!group.delivery.evidence?.recipientName?.trim()) missing.push(`${group.label}: recipient name required.`);
    if (!group.delivery.evidence?.signatureUrl) missing.push(`${group.label}: recipient signature required.`);
    if (["PENDING", "REJECTED"].includes(group.delivery.evidence?.reviewStatus || "")) missing.push(`${group.label}: delivery problem needs resolution.`);
  }
  return missing;
}

