"use client";
import DriverDeliveryProof from "@/components/admin/DriverDeliveryProof";
import { useParams } from "next/navigation";
import { OfficeQueue, queueTitles } from "@/components/admin/DriverOfficeQueues";
import { EmployeePayRates, EmployeeTimesheets } from "@/components/admin/DriverOfficePay";
import { DriverOfficeHistory, DriverOfficeSheets } from "@/components/admin/DriverOfficeSheets";
export default function DriverOfficePage() {
 const { section } = useParams<{ section: string }>();
 if (queueTitles[section]) return <OfficeQueue key={section} section={section} />;
 if (section === "pay-rates") return <EmployeePayRates />;
 if (section === "timesheets") return <EmployeeTimesheets />;
 if (section === "sheets") return <DriverOfficeSheets />;
 if (section === "proof") return <DriverDeliveryProof />;
 if (section === "history") return <DriverOfficeHistory />;
 return <p>Driver office section not found.</p>;
}
