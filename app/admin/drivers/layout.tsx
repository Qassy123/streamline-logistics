"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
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
export default function DriverOfficeLayout({ children }: { children: ReactNode }) {
  const path = usePathname(), { admin } = useAdminSession();
  return <div className="mx-auto max-w-[1500px] p-4 sm:p-6"><nav aria-label="Driver office sections" className="mb-6 flex flex-wrap gap-2">{tabs.filter(([label]) => !label.startsWith("Employee") || ["SUPER_ADMIN", "OFFICE_MANAGER", "ACCOUNTS"].includes(admin.role)).map(([label, href]) => <Link key={href} href={href} aria-current={path === href ? "page" : undefined} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${path === href ? "border-orange-600 bg-orange-600 text-white" : "border-slate-300 bg-white"}`}>{label}</Link>)}</nav>{children}</div>;
}
