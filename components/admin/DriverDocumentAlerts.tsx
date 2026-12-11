"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAdminSession } from "./AdminSession";
import { officeRequest } from "@/lib/driverOffice";
export default function DriverDocumentAlerts() {
  const { admin } = useAdminSession();
  const [alerts, setAlerts] = useState<{ driverId: string; name: string; document: string; expiry: string; expired: boolean }[]>([]);
  const allowed = ["SUPER_ADMIN", "OFFICE_MANAGER", "DISPATCHER"].includes(admin.role) && admin.sections.includes("drivers");
  useEffect(() => { if (!allowed) return; const abort = new AbortController(); const load = () => officeRequest<{ alerts: typeof alerts }>("/expiry-alerts", undefined, "POST", abort.signal).then(r => { if (!abort.signal.aborted) setAlerts(r.alerts); }).catch(() => {}); void load(); const timer = setInterval(() => void load(), 3600000); return () => { abort.abort(); clearInterval(timer); }; }, [allowed]);
  if (!alerts.length) return null;
  return <details className="mx-4 mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950"><summary className="cursor-pointer font-bold">Driver document expiry alerts ({alerts.length})</summary><ul className="mt-3 space-y-2 text-sm">{alerts.map(a => <li key={`${a.driverId}-${a.document}`}><Link className="font-semibold underline" href={`/admin/drivers/add?driver=${encodeURIComponent(a.driverId)}`}>{a.name}</Link> · {a.document} · {a.expired ? "Expired" : "Expires"} {a.expiry}</li>)}</ul></details>;
}
