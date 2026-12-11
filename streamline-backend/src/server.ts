import adminDriverOfficeRoutes from "./routes/adminDriverOffice";
import { processOfficeCompletions } from "./lib/driverOffice";
import { processDriverAssignmentSms } from "./lib/driverAssignmentSms";
import {attachCentralAdmin} from "./lib/centralAdmin";
import adminAssistantRoutes from "./routes/adminAssistant";
import {runInvoiceReminders} from "./routes/invoices";
import {processMonthlyTradeBilling} from "./lib/monthlyTradeBilling";
import { processCommercialContractBilling } from "./lib/commercialContracts";
import adminCommercialAllocationRoutes from "./routes/adminCommercialAllocations";
import adminCommercialContractRoutes from "./routes/adminCommercialContracts";
import { processAdminSms,smsConfiguration } from "./lib/adminSms";
import accountRecoveryRoutes from "./routes/accountRecovery";
import { processTradeDecisionEmails } from "./lib/tradeDecisionEmail";
import { driverVehicleRecords, adminVehicleRecords } from "./routes/vehicleRecords";
import { evidenceLinks } from "./lib/operationalEvidence";
import driverShiftRoutes from "./routes/driverShifts";
import adminHoursRoutes from "./routes/adminDriverHours";
import staffAuthRoutes from "./routes/adminAuth";
import express from "express";
import cors from "cors";
import fleetOperationsRoutes from "./routes/adminFleetOperations";
import dotenv from "dotenv";
import path from "path";

import quoteRoutes from "./routes/quotes";
import vehicleRoutes from "./routes/vehicles";
import bookingRoutes from "./routes/bookings";
import paymentRoutes from "./routes/payments";
import distanceRoutes from "./routes/distance";
import accountRoutes from "./routes/accounts";
import tradeAccountRoutes from "./routes/tradeAccounts";
import savedRouteRoutes from "./routes/savedRoutes";
import trackingRoutes from "./routes/tracking";
import contactRoutes from "./routes/contact";
import invoiceRoutes from "./routes/invoices";

// Driver Routes
import driverAuthRoutes from "./routes/driverAuth";
import driverJobsRoutes from "./routes/driverJobs";
import driverTrackingRoutes from "./routes/driverTracking";
import driverPodRoutes from "./routes/driverPod";

// Admin Routes
import adminDriverRoutes from "./routes/adminDrivers";
import adminCustomerRoutes from "./routes/adminCustomers";
import adminPlanningRoutes from "./routes/adminPlanning";
import adminReportsRoutes from "./routes/adminReports";
import adminNotificationRoutes from "./routes/adminNotifications";
import adminAuditRoutes from "./routes/adminAudit";
import adminPricingRoutes from "./routes/adminPricing";
import adminDocumentsRoutes from "./routes/adminDocuments";
import adminSearchRoutes from "./routes/adminSearch";
import adminPermissionsRoutes from "./routes/adminPermissions";
import adminSettingsRoutes from "./routes/adminSettings";
import adminTariffRoutes from "./routes/adminTariffs";
import adminDiscountRoutes from "./routes/adminDiscounts";
import adminCommercialTariffRoutes from "./routes/adminCommercialTariffs";

dotenv.config({
  path: path.resolve(process.cwd(), ".env"),
});

const app = express();

app.use(cors());
app.use(express.json());
app.use(attachCentralAdmin);
// Private evidence is signed only on authenticated operational route responses.
// Public customer routes never receive private evidence links.
app.use(["/api/driver", "/api/admin/drivers", "/api/admin/fleet-operations", "/api/admin/vehicle-records", "/api/admin/customers", "/api/admin/planning", "/api/bookings/admin", "/api/bookings/me", "/api/tracking/customer"], (_req, res, next) => {
  const json = res.json.bind(res); res.json = body => json(evidenceLinks(body)); next();
});
app.use("/api/driver/handovers", driverVehicleRecords);
app.use("/api/admin/vehicle-records", adminVehicleRecords);

/* ---------------------------------
   Customer Routes
---------------------------------- */

app.use("/api/quotes", quoteRoutes);
app.use("/api/vehicles", vehicleRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/distance", distanceRoutes);
app.use("/api/accounts", accountRoutes);
app.use("/api/trade-accounts", tradeAccountRoutes);
app.use("/api/saved-routes", savedRouteRoutes);
app.use("/api/tracking", trackingRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/invoices", invoiceRoutes);

/* ---------------------------------
   Driver Routes
---------------------------------- */

app.use("/api/driver/shifts", driverShiftRoutes);
app.use("/api/admin/fleet-operations", fleetOperationsRoutes);
app.use("/api/admin/driver-hours", adminHoursRoutes);
app.use("/api/recovery", accountRecoveryRoutes);
app.use("/api/admin/auth", staffAuthRoutes);
app.use("/api/driver/auth", driverAuthRoutes);
app.use("/api/driver/jobs", driverJobsRoutes);
app.use("/api/driver/tracking", driverTrackingRoutes);
app.use("/api/driver/pod", driverPodRoutes);

/* ---------------------------------
   Admin Routes
---------------------------------- */

app.use("/api/admin/drivers/office", adminDriverOfficeRoutes);
app.use("/api/admin/drivers", adminDriverRoutes);
app.use("/api/admin/assistant", adminAssistantRoutes);
app.use("/api/admin/customers", adminCustomerRoutes);
app.use("/api/admin/commercial-contracts", adminCommercialContractRoutes);
app.use("/api/admin/commercial-allocations", adminCommercialAllocationRoutes);
app.use("/api/admin/planning", adminPlanningRoutes);
app.use("/api/admin/reports", adminReportsRoutes);
app.use("/api/admin/notifications", adminNotificationRoutes);
app.use("/api/admin/audit", adminAuditRoutes);
app.use("/api/admin/pricing", adminPricingRoutes);
app.use("/api/admin/documents", adminDocumentsRoutes);
app.use("/api/admin/search", adminSearchRoutes);
app.use("/api/admin/permissions", adminPermissionsRoutes);
app.use("/api/admin/settings", adminSettingsRoutes);
app.use("/api/admin/tariffs", adminTariffRoutes);
app.use("/api/admin/commercial-tariffs", adminCommercialTariffRoutes);
app.use("/api/admin/discounts", adminDiscountRoutes);

/* ---------------------------------
   Health Check
---------------------------------- */

app.get("/", (_request, response) => {
  response.json({
    success: true,
    message: "Streamline Backend Running",
    version: "1.0",
  });
});

const PORT = process.env.PORT || 5000;
const INVOICE_REMINDER_INTERVAL_MS = 60 * 60 * 1000;
const INVOICE_REMINDER_INITIAL_DELAY_MS = 60 * 1000;
const BILLING_CYCLE_INTERVAL_MS = 60 * 60 * 1000;
const BILLING_CYCLE_INITIAL_DELAY_MS = 90 * 1000;

async function processInvoiceReminders(){try{const result=await runInvoiceReminders();console.log(`Invoice reminders processed. Sent: ${result.sent}, skipped: ${result.skipped}, failures: ${result.failures.length}.`);}catch(error){console.error("Invoice reminder scheduler error:",error);}}
async function processAutomaticBillingCycles(){try{const result=await processMonthlyTradeBilling();console.log(`Automatic billing cycles processed. Created: ${result.created.length}, failures: ${result.failures.length}.`);}catch(error){console.error("Automatic billing-cycle scheduler error:",error);}}

app.listen(PORT, () => {
  console.log(`Streamline Backend running on port ${PORT}`);
  const runOffice = () => { void processOfficeCompletions().catch(e => console.error("Office completion scheduler failed", e)); void processDriverAssignmentSms().catch(e => console.error("Driver assignment SMS failed", e)); };
  setTimeout(runOffice, 20000); setInterval(runOffice, 60000);
  const sms=smsConfiguration();if(sms.enabled&&!sms.ready)console.warn("Admin SMS is enabled but provider settings are incomplete.");
  const runSms=()=>void processAdminSms().catch(()=>console.error("Admin SMS processing failed. Check provider settings and outbox records."));
  setTimeout(runSms,15000);setInterval(runSms,30000);

  setTimeout(() => {
    void processInvoiceReminders();

    setInterval(() => {
      void processInvoiceReminders();
    }, INVOICE_REMINDER_INTERVAL_MS);
  }, INVOICE_REMINDER_INITIAL_DELAY_MS);

  setTimeout(() => {
    void processAutomaticBillingCycles();
    void processCommercialContractBilling().catch(error => console.error("Commercial contract billing scheduler error:", error));
    void processTradeDecisionEmails().catch(error => console.error("Trade decision email retry failed:", error));

    setInterval(() => {
      void processAutomaticBillingCycles();
      void processCommercialContractBilling().catch(error => console.error("Commercial contract billing scheduler error:", error));
      void processTradeDecisionEmails().catch(error => console.error("Trade decision email retry failed:", error));
    }, BILLING_CYCLE_INTERVAL_MS);
  }, BILLING_CYCLE_INITIAL_DELAY_MS);
});
