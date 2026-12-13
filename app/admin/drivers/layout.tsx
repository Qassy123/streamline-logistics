"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { officeRequest } from "@/lib/driverOffice";
import { useAdminSession } from "@/components/admin/AdminSession";
const tabs = [
  ["Add new driver’s profile", "/admin/drivers/add"], ["Drivers list", "/admin/drivers"],
  ["Bookings to allocate business + trade", "/admin/drivers/office/business-allocate"],
  ["Bookings in transit business + trade", "/admin/drivers/office/business-transit"],
  ["Completed bookings business + trade", "/admin/drivers/office/business-completed"],
  ["Shifts to allocate commercial", "/admin/drivers/office/commercial-allocate"],
  ["Shifts in progress commercial", "/admin/drivers/office/commercial-progress"],
  ["Completed shifts commercial", "/admin/drivers/office/commercial-completed"],
  ["Delivery proof", "/admin/drivers/office/proof"],
  ["Employee pay rates", "/admin/drivers/office/pay-rates"], ["Employee timesheets + payslips", "/admin/drivers/office/timesheets"],
  ["Route / time + checksheets print", "/admin/drivers/office/sheets"], ["Shift + vehicle history", "/admin/drivers/office/history"],
];
const trafficLightClasses: Record<string, string> = {
  "/admin/drivers/office/business-allocate": "border-[#FF0000] bg-[#FF0000] text-black",
  "/admin/drivers/office/commercial-allocate": "border-[#FF0000] bg-[#FF0000] text-black",
  "/admin/drivers/office/business-transit": "border-[#FF5F00] bg-[#FF5F00] text-black",
  "/admin/drivers/office/commercial-progress": "border-[#FF5F00] bg-[#FF5F00] text-black",
  "/admin/drivers/office/business-completed": "border-[#00FF22] bg-[#00FF22] text-black",
  "/admin/drivers/office/commercial-completed": "border-[#00FF22] bg-[#00FF22] text-black",
};
function tabClasses(href: string, active: boolean) {
  if (active) return "border-[#7C3AED] bg-[#7C3AED] text-white ring-2 ring-[#7C3AED] ring-offset-2";
  return trafficLightClasses[href] || "border-slate-300 bg-white";
}
export default function DriverOfficeLayout({ children }: { children: ReactNode }) {
  const path = usePathname(), { admin } = useAdminSession();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [expiryCount, setExpiryCount] = useState(0);
  useEffect(() => {
    if (!["SUPER_ADMIN", "OFFICE_MANAGER", "DISPATCHER"].includes(admin.role)) return;
    let disposed = false, generation = 0;
    const controller = new AbortController();
    const refresh = async () => {
      if (document.visibilityState === "hidden") return;
      const cycle = ++generation;
      const [queues, expiry] = await Promise.allSettled([
        officeRequest<{ counts: Record<string, number> }>("/queue-counts", undefined, "GET", controller.signal),
        officeRequest<{ alerts: { driverId: string }[] }>("/expiry-alerts", undefined, "GET", controller.signal),
      ]);
      if (!disposed && cycle === generation) {
        setCounts(queues.status === "fulfilled" ? queues.value.counts : {});
        setExpiryCount(expiry.status === "fulfilled" ? new Set(expiry.value.alerts.map(alert => alert.driverId)).size : 0);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("driver-office-queues-changed", refresh);
    return () => {
      disposed = true; controller.abort(); window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("driver-office-queues-changed", refresh);
    };
  }, [path, admin.role]);
  const tabCount = (href: string) => href === "/admin/drivers" ? expiryCount : counts[href.split("/").pop()!] || 0;
  return <div className="mx-auto max-w-[1500px] p-4 sm:p-6"><nav aria-label="Driver office sections" className="mb-6 flex flex-wrap gap-2">{tabs.filter(([label]) => !label.startsWith("Employee") || ["SUPER_ADMIN", "OFFICE_MANAGER", "ACCOUNTS"].includes(admin.role)).map(([label, href]) => <Link key={href} href={href} aria-current={path === href ? "page" : undefined} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${tabClasses(href, path === href)}`}>{label}{tabCount(href) > 0 && <span className="ml-2 inline-flex min-w-6 items-center justify-center rounded-full bg-white px-1.5 text-xs font-bold text-slate-950" aria-label={`${tabCount(href)} items`}>{tabCount(href)}</span>}</Link>)}</nav>{children}</div>;
}
