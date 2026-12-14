const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(process.env.FLEET_RELEASE_ROOT || process.cwd());
const deps = process.env.FLEET_RELEASE_DEPS || root;
const dependency = name => require(require.resolve(name, { paths: [deps, path.join(deps, "streamline-backend")] }));
const ts = dependency("typescript");
const { Prisma } = dependency("@prisma/client");
const D = n => new Prisma.Decimal(n);
const source = rel => fs.readFileSync(path.join(root, rel), "utf8");
const futureDate = new Date("2099-05-04T00:00:00Z");
const contract = {
  id: "contract", customerId: "customer", startsAt: "20:00", vehicleType: "LWB High Roof Van",
  collectionAddress: "Collection", deliveryAddress: "Delivery", purchaseOrder: "PO1",
  fare8Hours: D(280), fare12Hours: D(400), includedMiles8: D(100), includedMiles12: D(100), extraMileRate: D("1.25"),
};
const rows = [];
const links = [];
let shifts = [];
let invoice;
let invoiceLines = [];
let bookedRows = [];
let locked = false;
let weeklyMileageRows = [];
const prisma = {
  commercialContractWeeklyMileage: { findMany: async () => weeklyMileageRows },
  $transaction: async run => {
    locked = false;
    return run(prisma);
  },
  $executeRaw: async () => { locked = true; },
  booking: { createMany: async ({data}) => rows.push(...data) },
  companySettings: { findFirst: async () => ({ id:"settings", vatRate:D(20) }) },
  commercialContract: { findUnique: async () => contract },
  commercialContractShift: {
    createMany: async ({data}) => { assert(data.every(shift => rows.some(booking => booking.id === shift.bookingId))); },
    updateMany: async () => ({count:1}),
    findMany: async ({where, select}) => {
      if (!where.serviceDate.lt) return shifts.filter(shift => shift.serviceDate >= where.serviceDate.gte);
      const matches = shifts.filter(shift => shift.serviceDate >= (where.serviceDate.gte || new Date(0)) && shift.serviceDate < where.serviceDate.lt);
      return select ? matches.map(({serviceDate}) => ({serviceDate,contractId:contract.id})) : matches;
    },
  },
  commercialContractInvoice: {
    findMany: async () => links,
    findUnique: async ({where}) => links.find(row => row.contractId === where.contractId_month.contractId && row.month === where.contractId_month.month),
    create: async ({data}) => { assert(locked);links.push(data); },
  },
  invoice: {
    create: async ({data}) => { assert(locked);invoice={...data,id:"invoice"};return invoice; },
    update: async ({data}) => Object.assign(invoice,data),
  },
  invoiceLine: {
    deleteMany: async () => { invoiceLines = []; },
    createMany: async ({data}) => { invoiceLines=data; },
    findMany: async () => invoiceLines,
  },
  invoiceBooking: {
    deleteMany: async () => { bookedRows=[]; },
    createMany: async ({data}) => { bookedRows=data; },
  },
  invoiceAuditEvent: {create:async()=>{}},
};
prisma.commercialContract.findMany = async () => contract.weeklyMileageFrom ? [{ ...contract, shifts }] : [];
function load(rel, mocks = {}) {
  const module = {exports:{}};
  const js = ts.transpileModule(source(rel), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInNewContext(js, { module,exports:module.exports,Date,Intl,Error,console, require: name =>
    name in mocks ? mocks[name] : name.startsWith(".") ? load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),name))+".ts",mocks) : dependency(name) });
  return module.exports;
}
const billing = load("streamline-backend/src/lib/commercialContracts.ts", {
  "./prisma": {prisma}, "./invoiceNumber": {reserveInvoiceNumber:async()=>"51"},
});
const grid = load("lib/existingBookingsGrid.ts").existingBookingsGrid;
const calendar = load("lib/bookingCalendar.ts").calendarInterval;
function shift(id, day, hours, status, actualMiles, guaranteed = true, decision = null) {
  return {id,bookingId:id,serviceDate:new Date(day+"T00:00:00Z"),hours,guaranteed,
    actualMiles:actualMiles === null ? null : D(actualMiles),decision,booking:{id,reference:id,status}};
}
(async () => {
  const planned = billing.scheduledContractShifts(futureDate,new Date("2099-05-10T00:00:00Z"),[12,8,8,8,8,0,0]);
  assert.equal(planned.length,5);
  await billing.createContractShifts(prisma,contract,planned,true,"staff");
  assert.equal(rows.length,5);
  const day = rows[0].collectionDate.toISOString().slice(0,10);
  const booking = {...rows[0],collectionDate:rows[0].collectionDate.toISOString(),
    estimatedStartTime:rows[0].estimatedStartTime.toISOString(),estimatedEndTime:rows[0].estimatedEndTime.toISOString(),vehicleAvailableAt:rows[0].vehicleAvailableAt.toISOString()};
  const nextDay = new Date(+rows[0].collectionDate+86400000).toISOString().slice(0,10);
  assert.equal(+rows[0].estimatedEndTime - +rows[0].estimatedStartTime,12*3600000);
  assert.deepEqual(JSON.parse(JSON.stringify(calendar(booking,day))),{start:1200,end:1440});
  assert.deepEqual(JSON.parse(JSON.stringify(calendar(booking,nextDay))),{start:0,end:480});
  assert.equal(grid([booking],[],day)[0].items[0].assignment,"unassigned");
  assert.equal(grid([booking],[],nextDay)[0].items[0].assignment,"unassigned");
  const van={id:"van",name:"Van",vehicleType:contract.vehicleType};
  assert.equal(grid([{...booking,vehicleId:"van",status:"ASSIGNED"}],[van],day)[0].items[0].assignment,"assigned");
  console.log("PASS recurring shifts appear on Existing Bookings and preserve overnight 12-hour blocks before and after assignment.");

  await billing.createContractShifts(prisma, {...contract, deliveryAddress: ""}, planned, true, "staff");
  await billing.createContractShifts(prisma, {...contract, deliveryAddress: ""}, [planned[0]], false, "staff");
  assert.equal(rows[0].deliveryAddress, "Delivery");
  assert.equal(rows.length, 11);
  const pending = rows.slice(5);
  assert(pending.every(row => row.deliveryAddress === "" && row.status === "CONFIRMED"));
  assert.equal(grid([{...booking, deliveryAddress: ""}], [], day)[0].items.length, 1);

  const handlers = new Map();
  const router = { use() {} };
  for (const method of ["get", "post", "patch", "delete"]) router[method] = (url, fn) => handlers.set(url, fn);
  class PortalError extends Error { constructor(status, message) { super(message); this.name = "DriverPortalError"; this.status = status; } }
  let driverLookedUp = false;
  let dispatchBooking = {...pending[0], commercialContractShift: {id: "shift"}};
  const dispatchDb = {
    booking: { findUnique: async () => dispatchBooking },
    auditLog: { findFirst: async () => null },
    $queryRaw: async () => { driverLookedUp = true; },
    driver: { findUnique: async () => null },
  };
  load("streamline-backend/src/routes/adminDrivers.ts", {
    "../lib/dutyPlanning": {},
    express: { Router: () => router },
    "../lib/prisma": { prisma: dispatchDb },
    "../lib/driverPortal": { DriverPortalError: PortalError, text: value => typeof value === "string" ? value.trim() : "",
      requestId: value => value, withBookingLock: async (_id, run) => run(dispatchDb) },
    "../lib/fleetOperations": { fleetMutation: async () => {} },
    "../lib/operationalSheets": {}, "../lib/adminAccess": {},
  });
  const assign = async () => {
    const result = { locals: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await handlers.get("/:id/assign-job")({params:{id:"driver"},body:{bookingId:dispatchBooking.id,vehicleId:"van",requestId:"test"}}, result);
    return result;
  };
  const blocked = await assign();
  assert.equal(blocked.code, 409);
  assert.match(blocked.body.error, /delivery address before assigning/);
  assert.equal(driverLookedUp, false);
  dispatchBooking = {...dispatchBooking, deliveryAddress:"New destination"};
  assert.match((await assign()).body.error, /active driver/);
  assert.equal(driverLookedUp, true);
  assert.equal(pending[1].deliveryAddress, "");
  console.log("PASS variable destinations work for recurring and extra shifts, stay on the grid, and block driver assignment until provided.");

  await billing.createContractShifts(prisma, {...contract, startsAt:""}, [planned[0]], true, "staff");
  const untimed = rows.at(-1);
  assert.equal(untimed.estimatedStartTime, null);
  assert.equal(untimed.estimatedEndTime, null);
  assert.equal(untimed.collectionWindow, "");
  const asGridBooking = row => ({
    ...row, collectionDate:row.collectionDate.toISOString(), commercialContractShift:{id:"rota-shift"},
    estimatedStartTime:row.estimatedStartTime?.toISOString(), estimatedEndTime:row.estimatedEndTime?.toISOString(),
    vehicleAvailableAt:row.vehicleAvailableAt?.toISOString(),
  });
  assert.equal(grid([asGridBooking(untimed)],[],day)[0].label,"Time to be confirmed");
  dispatchBooking = {...untimed, commercialContractShift:{id:"rota-shift"}};
  assert.match((await assign()).body.error,/start time in Weekly Rota/);

  const rotaBooking = {...untimed, driverId:null, driverJourneyStartedAt:null, reservation:null, updatedAt:new Date("2026-11-08T12:00Z")};
  const previous = {serviceDate:new Date(+futureDate-7*86400000), booking:rows[0]};
  const rotaShift = {id:"rota-shift",hours:12,serviceDate:futureDate,booking:rotaBooking};
  let distanceMiles = 132;
  let mapError = false;
  let audit;
  class MapsError extends Error { constructor(message, status) { super(message); this.status = status; } }
  const rotaDb = {
    companySettings:{findFirst:async () => ({vatRate:D(20)})},
    auditLog:{create:async ({data}) => {audit=data;}},
    commercialContract: {findFirst:async () => ({shifts:[previous,rotaShift]})},
    commercialContractShift: {
      update:async () => {},
      findFirst:async ({where}) => where.id === rotaShift.id && where.contract.customerId === "customer" ?
        {...rotaShift, contract} : null,
      findMany:async ({where}) => {
      assert.equal(where.contractId,"contract");
      assert.equal(where.contract.customerId,"customer");
      assert.equal(+where.serviceDate.gte,+futureDate);
      assert.equal(+where.serviceDate.lt,+futureDate+7*86400000);
      return where.id.in.includes(rotaShift.id) ? [rotaShift] : [];
    }},
    booking: {updateMany:async ({where,data}) => {
      assert.equal(where.id,rotaBooking.id);
      assert.equal(where.driverId,null);
      if (data.deliveryAddress) assert.equal(Object.keys(data).sort().join(","),"deliveryAddress,totalPrice");
      else assert.equal(Object.keys(data).sort().join(","),"collectionWindow,estimatedEndTime,estimatedStartTime,vehicleAvailableAt");
      Object.assign(rotaBooking,data);
      return {count:1};
    }},
  };
  let role="OFFICE_MANAGER";
  const rotaHandlers = new Map();
  const rotaRouter = {use() {}};
  for (const method of ["get","post","patch","delete"]) rotaRouter[method] = (url, fn) => rotaHandlers.set(method+url,fn);
  load("streamline-backend/src/routes/adminCommercialContracts.ts",{
    express:{Router:()=>rotaRouter}, "../lib/prisma":{prisma:rotaDb}, "../lib/commercialContracts":billing,
    "../lib/centralAdmin":{centralAdminAccess:()=>({admin:{role,id:"staff"}})},
    "../lib/googleMaps":{
      GoogleMapsError:MapsError,
      geocodeGoogleAddress:async (_address,label) => {
        if (mapError) throw new MapsError("Check the postcode.",400);
        return {coordinates:label === "Collection address" ? [1,2] : [3,4]};
      },
      calculateGoogleRoute:async coordinates => {
        assert.equal(JSON.stringify(coordinates),"[[1,2],[3,4]]");
        return {distanceMiles};
      },
    },
    "../lib/fleetOperations":{staffActor:()=>({}),fleetMutation:async()=>{},fleetTransaction:async (_actor,_reason,run)=>run(rotaDb)},
  });
  const callRota = async (method, body) => {
    const result={status(code){this.code=code;return this;},json(payload){this.body=payload;}};
    await rotaHandlers.get(method+"/:customerId/:contractId/rota")({params:{customerId:"customer",contractId:"contract"},query:{week:day},body},result);
    return result;
  };
  const week = await callRota("get");
  assert.equal(week.body.shifts.length,1);
  assert.equal(week.body.previous.length,1);
  const payload={week:day,shifts:[{id:rotaShift.id,startsAt:"22:00",expectedUpdatedAt:rotaBooking.updatedAt.toISOString()}]};
  role="READ_ONLY";
  assert.equal((await callRota("patch",payload)).code,403);
  role="OFFICE_MANAGER";
  assert.equal((await callRota("patch",{...payload,shifts:[{...payload.shifts[0],expectedUpdatedAt:"2025-01-01T00:00Z"}]})).code,409);
  assert.equal((await callRota("patch",{...payload,shifts:[{...payload.shifts[0],id:"different-shift"}]})).code,409);
  assert.equal((await callRota("patch",payload)).body.message,"Weekly rota saved.");
  assert.equal(rotaBooking.collectionWindow,"22:00-10:00");
  assert.equal(+rotaBooking.estimatedEndTime-+rotaBooking.estimatedStartTime,12*3600000);
  assert.equal(grid([asGridBooking(rotaBooking)],[],day)[0].items[0].timed,true);
  assert.equal(calendar(asGridBooking(rotaBooking),nextDay).end,600);
  rotaBooking.driverId="driver";
  assert.equal((await callRota("patch",payload)).code,409);
  console.log("PASS weekly rota loads both weeks, schedules the existing shift overnight, and rejects stale, out-of-scope, or assigned shifts.");
  rotaBooking.driverId=null;
  async function saveAddress(address, customerId="customer") {
    const result={status(code){this.code=code;return this;},json(body){this.body=body;}};
    await rotaHandlers.get("patch/:customerId/:contractId/shifts/:shiftId/delivery")({
      params:{customerId,contractId:contract.id,shiftId:rotaShift.id},
      body:{deliveryAddress:address,expectedUpdatedAt:rotaBooking.updatedAt.toISOString()},
    }, result);
    return result;
  }
  assert.equal((await saveAddress("New destination", "wrong-customer")).code,404);
  mapError=true;
  assert.equal((await saveAddress("Unmatched")).code,400);
  assert.equal(rotaBooking.deliveryAddress,"Delivery");
  assert.equal(rotaBooking.totalPrice.toFixed(2),"480.00");
  mapError=false;
  const repriced = await saveAddress("New destination");
  assert.equal(repriced.body.total,"528.00");
  assert.equal(repriced.body.distanceMiles,132);
  assert.equal(rotaBooking.deliveryAddress,"New destination");
  assert.equal(audit.newValue.distanceMiles,132);
  distanceMiles=50;
  assert.equal((await saveAddress("Closer destination")).body.total,"480.00");
  rotaBooking.driverId="driver";
  assert.equal((await saveAddress("Assigned")).code,409);
  assert.equal(rotaBooking.deliveryAddress,"Closer destination");
  assert.match(source("streamline-backend/src/lib/adminNewNotices.ts"),/NOT EXISTS.*CommercialContractShift.*bookingId/);
  console.log("PASS rota saves address and tariff estimate together, restores base fare for shorter routes, and hides contract notices.");


  const managed = {...contract, startsAt:"", startsOn:futureDate, endsOn:new Date(+futureDate+86400000),
    endedAt:null, updatedAt:new Date("2026-11-08T12:00Z"), weeklyPattern:[8,8,8,8,8,0,0]};
  const futureUnassigned={...rotaShift, guaranteed:true, hours:8,booking:{...rotaBooking,status:"CONFIRMED",driverId:null,vehicleId:null,driverJourneyStartedAt:null}};
  const futureAssigned={...futureUnassigned,id:"assigned",serviceDate:new Date(+futureDate+86400000),
    booking:{...futureUnassigned.booking,id:"assigned-booking",driverId:"driver",status:"ASSIGNED"}};
  const historic={...futureUnassigned,id:"completed",serviceDate:new Date("2026-10-01T00:00Z"),
    booking:{...futureUnassigned.booking,id:"completed-booking",status:"COMPLETED"}};
  let managedShifts=[historic,futureUnassigned,futureAssigned];
  const editUpdates=[];
  const deleted=[];
  rotaDb.$transaction=async run=>run(rotaDb);
  rotaDb.$executeRaw=async()=>{};
  rotaDb.commercialContract.findFirst=async ({where,include})=> {
    if (where.customerId !== "customer") return null;
    return {...managed,shifts:managedShifts.filter(shift=>shift.serviceDate>=include.shifts.where.serviceDate.gte)};
  };
  rotaDb.commercialContract.update=async ({data})=>Object.assign(managed,data);
  rotaDb.booking.updateMany=async ({where,data})=>{
    const match=managedShifts.find(row=>row.booking.id===where.id);
    editUpdates.push(match.id);
    Object.assign(match.booking,data);
    return {count:1};
  };
  rotaDb.commercialContractShift.update=async ({where,data})=>Object.assign(managedShifts.find(row=>row.id===where.id),data);
  rotaDb.booking.deleteMany=async ({where})=>{
    assert.deepEqual(JSON.parse(JSON.stringify(where.invoices)),{none:{}});
    const ids=where.OR.map(row=>row.id);
    deleted.push(...ids);
    managedShifts=managedShifts.filter(row=>!ids.includes(row.booking.id));
    return {count:ids.length};
  };
  const manage=async (method,body)=>{
    const result={status(code){this.code=code;return this;},json(payload){this.body=payload;}};
    await rotaHandlers.get(method+"/:customerId/:contractId")({params:{customerId:"customer",contractId:contract.id},body},result);
    return result;
  };
  const contractVersion={expectedUpdatedAt:managed.updatedAt.toISOString()};
  const edits={...contractVersion,endsOn:managed.endsOn.toISOString().slice(0,10),collectionAddress:"New collection",
    deliveryAddress:"Delivery",weeklyPattern:[12,8,8,8,8,0,0]};
  assert.match((await manage("patch",edits)).body.message,/future unassigned/);
  assert.deepEqual(editUpdates,[futureUnassigned.id]);
  assert.equal(futureUnassigned.hours,12);
  assert.equal(futureAssigned.booking.collectionAddress,"Collection");
  assert.equal(historic.booking.collectionAddress,"Collection");
  assert.equal((await manage("delete",contractVersion)).code,409);
  assert.equal(deleted.length,0);
  futureAssigned.booking.driverId=null;
  futureAssigned.booking.status="CONFIRMED";
  assert.match((await manage("delete",contractVersion)).body.message,/history was kept/);
  assert.equal(managedShifts.length,1);
  assert.equal(managedShifts[0].id,historic.id);
  assert(managed.endedAt);
  assert.match((await manage("delete",contractVersion)).body.message,/Contract ended/);
  console.log("PASS contract editing updates future unassigned shifts only, and ending preserves history and refuses assigned work.");

  const cancellationHandlers = new Map();
  const cancellationRouter = {use() {}};
  for (const method of ["get","post","patch","delete"]) cancellationRouter[method] = (url, fn) => cancellationHandlers.set(method+url,fn);
  const cancellationBooking = {
    id:"cancel-shift-booking",status:"ASSIGNED",updatedAt:new Date(),driverId:null,vehicleId:null,reservation:{id:"hold"},
    commercialContractShift:{id:"cancel-shift",contractId:contract.id,serviceDate:futureDate,contract},
  };
  let cancelledUpdates=0, draftRefreshes=0, pendingReview=false, finalised=false;
  const cancelDb = {
    $transaction:async run => run(cancelDb),
    $executeRaw:async () => {},
    $queryRaw:async () => {},
    booking:{
      findUnique:async () => cancellationBooking,
      findUniqueOrThrow:async () => cancellationBooking,
      update:async ({data}) => {
        assert.equal(data.reservation.update.status,"CANCELLED");
        cancelledUpdates++;
        return Object.assign(cancellationBooking,{status:data.status});
      },
    },
    commercialContractInvoice:{findUnique:async () => ({invoiceId:"draft",invoice:{status:finalised?"ISSUED":"DRAFT"}})},
    commercialContractShift:{update:async ({data}) => {assert.equal(data.decision,null);pendingReview=true;}},
  };
  const cancelMocks=Object.fromEntries(["adminNewNotices","collectionSchedule","bookingSections","bookingRefunds",
    "bookingChanges","completedJobs","calendarBookingRange","driverPayroll","fleetAvailability"].map(name=>["../lib/"+name,{}]));
  load("streamline-backend/src/routes/bookings.ts",{
    ...cancelMocks, express:{Router:()=>cancellationRouter}, "../lib/prisma":{prisma:cancelDb},
    "../lib/centralAdmin":{centralAdminAccess:()=>({authorised:true,admin:{id:"staff",name:"Staff"}})},
    "../lib/commercialContracts":{refreshContractDraft:async (_tx,_contract,_month,id) => {assert.equal(id,"draft");draftRefreshes++;}},
    "../lib/driverPortal":{DriverPortalError:PortalError}, "../lib/fleetOperations":{fleetMutation:async()=>{}},
  });
  const cancel = async () => {
    const result={status(code){this.code=code;return this;},json(payload){this.body=payload;}};
    await cancellationHandlers.get("post/admin/:id/cancel")({params:{id:cancellationBooking.id}},result);
    return result;
  };
  finalised=true;
  assert.equal((await cancel()).code,409);
  finalised=false;
  cancellationBooking.status="IN_PROGRESS";
  assert.equal((await cancel()).code,409);
  assert.equal(cancelledUpdates,0);
  cancellationBooking.status="ASSIGNED";
  assert.equal((await cancel()).body.booking.status,"CANCELLED");
  assert.equal((await cancel()).body.success,true);
  assert.equal(cancelledUpdates,1);
  assert.equal(draftRefreshes,1);
  assert(pendingReview);
  console.log("PASS cancelling one shift releases its reservation, flags the draft for review, and safely handles repeat cancellation.");

  shifts=[
    shift("a","2026-10-02",8,"COMPLETED",130),
    shift("b","2026-10-03",12,"CANCELLED",null),
    shift("c","2026-10-04",8,"COMPLETED",null),
    shift("d","2026-10-05",8,"CANCELLED",null,false),
  ];
  await billing.processCommercialContractBilling(new Date("2026-10-31T12:00:00Z"));
  assert.equal(links.length,0);
  await billing.processCommercialContractBilling(new Date("2026-11-01T12:00:00Z"));
  await billing.processCommercialContractBilling(new Date("2026-11-01T12:00:00Z"));
  assert.equal(links.length,1);
  assert.equal(invoice.status,"DRAFT");
  assert.equal(invoice.issuedAt.toISOString().slice(0,10),"2026-11-01");
  assert.equal(invoice.dueDate.toISOString().slice(0,10),"2026-11-15");
  assert.equal(invoice.subtotal.toFixed(2),"997.50");
  assert.equal(invoiceLines.length,3);
  assert.equal(bookedRows.length,4);
  await assert.rejects(billing.refreshContractDraft(prisma,contract,"2026-10",invoice.id,true),/Review 3 shift/);
  shifts[1].decision="BILL";
  shifts[2].actualMiles=D(50);
  shifts[3].decision="WAIVE";
  await billing.refreshContractDraft(prisma,contract,"2026-10",invoice.id,true);
  assert.equal(invoice.total.toFixed(2),"1197.00");
  assert.equal(invoiceLines.find(line=>line.chargeType==="MILEAGE").quantity.toFixed(2),"30.00");
  shifts[1].decision="WAIVE";
  await billing.refreshContractDraft(prisma,contract,"2026-10",invoice.id,true);
  assert.equal(invoice.subtotal.toFixed(2),"597.50");
  console.log("PASS one pending invoice per contract month, full guaranteed fare pending review, waiver, and excess-only mileage.");

  contract.weeklyMileageFrom = new Date("2026-10-26T00:00:00Z");
  shifts = [
    shift("weekly-a","2026-10-26",8,"COMPLETED",140),
    shift("weekly-b","2026-10-27",8,"COMPLETED",null),
    shift("weekly-c","2026-10-28",8,"COMPLETED",null),
    shift("weekly-d","2026-10-29",8,"COMPLETED",null),
    shift("weekly-e","2026-10-30",8,"COMPLETED",null),
  ];
  assert.equal(billing.commercialWeekMonth(contract.weeklyMileageFrom),"2026-11");
  assert.equal((await billing.readCommercialWeeks(prisma,contract,"2026-10")).length,0);
  const due = (await billing.readCommercialWeeks(prisma,contract,"2026-11",new Date("2026-11-02T00:00Z")))[0];
  assert.equal(due.due,true);
  assert.equal(due.includedMiles.toFixed(0),"500");
  await assert.rejects(billing.refreshContractDraft(prisma,contract,"2026-11",invoice.id,true),/Review weekly mileage/);
  weeklyMileageRows=[{weekStart:contract.weeklyMileageFrom,actualMiles:D(540),updatedAt:new Date("2026-11-02T08:00Z")}];
  const reviewed = (await billing.readCommercialWeeks(prisma,contract,"2026-11",new Date("2026-11-02T09:00Z")))[0];
  assert.equal(reviewed.due,false);
  assert.equal(reviewed.excessMiles.toFixed(0),"40");
  assert.equal(reviewed.netCharge.toFixed(2),"50.00");
  await billing.refreshContractDraft(prisma,contract,"2026-10",invoice.id,true);
  assert.equal(invoiceLines.filter(line=>line.chargeType==="MILEAGE").length,0);
  await billing.processCommercialContractBilling(new Date("2026-12-01T12:00Z"));
  assert.equal(links.filter(row=>row.month==="2026-11").length,1);
  assert.equal(invoice.total.toFixed(2),"60.00");
  assert.match(invoiceLines[0].description,/Weekly excess mileage/);
  assert.equal(invoiceLines[0].quantity.toFixed(0),"40");
  await billing.refreshContractDraft(prisma,contract,"2026-11",invoice.id,true);
  assert.equal(invoice.total.toFixed(2),"60.00");
  weeklyMileageRows[0].actualMiles=D(480);
  await billing.refreshContractDraft(prisma,contract,"2026-11",invoice.id,true);
  assert.equal(invoice.total.toFixed(2),"0.00");
  console.log("PASS weekly allowances pool, notices clear on review, and cross-month mileage invoices once without reusing daily mileage.");

  const weeklyVersion = { ...contract };
  let finalisedWeek = false;
  let persistedWeek;
  const weeklyTx = {
    $executeRaw: async () => {},
    commercialContract: { findFirst: async () => weeklyVersion },
    commercialContractShift: prisma.commercialContractShift,
    commercialContractWeeklyMileage: {
      findMany: async () => persistedWeek ? [persistedWeek] : [],
      upsert: async ({ create, update }) => {
        persistedWeek = { ...create, ...update, updatedAt: new Date("2026-11-09T00:00Z") };
      },
    },
    commercialContractInvoice: { findUnique: async () => finalisedWeek ? { invoice: { status: "PAID" } } : null },
    auditLog: { create: async () => {} },
  };
  rotaDb.$transaction = async run => run(weeklyTx);
  async function saveWeek(actualMiles, expectedUpdatedAt = null) {
    const result = { status(code) { this.code=code; return this; }, json(body) { this.body=body; } };
    await rotaHandlers.get("patch/:customerId/:contractId/weekly-review")({
      params:{customerId:"customer",contractId:"contract"},body:{week:"2026-10-26",actualMiles,expectedUpdatedAt},
    },result);
    return result;
  }
  assert.equal((await saveWeek("-1")).code,400);
  role="READ_ONLY";
  assert.equal((await saveWeek("540")).code,403);
  role="OFFICE_MANAGER";
  finalisedWeek=true;
  assert.equal((await saveWeek("540")).code,409);
  assert.equal(persistedWeek,undefined);
  finalisedWeek=false;
  assert.equal((await saveWeek("540")).body.message,"Weekly mileage saved.");
  assert.equal(persistedWeek.actualMiles.toFixed(0),"540");
  assert.equal((await saveWeek("100")).code,409);
  assert.equal(persistedWeek.actualMiles.toFixed(0),"540");

  const editableShift={...rotaShift, hours:8, estimatedMiles:D(50), contract,
    booking:{...rotaBooking, status:"CONFIRMED", driverId:null, vehicleId:null, reservation:null}};
  rotaDb.commercialContractShift.findFirst=async()=>editableShift;
  rotaDb.commercialContractShift.update=async({data})=>Object.assign(editableShift,data);
  rotaDb.booking.update=async({data})=>Object.assign(editableShift.booking,data);
  const shiftAction=async(path,body)=>{
    const result={status(code){this.code=code;return this;},json(payload){this.body=payload;}};
    await rotaHandlers.get("patch/:customerId/:contractId/shifts/:shiftId/"+path)({
      params:{customerId:"customer",contractId:"contract",shiftId:editableShift.id},body,
    },result);
    return result;
  };
  assert.equal((await shiftAction("hours",{hours:12,expectedUpdatedAt:"stale"})).code,409);
  assert.equal((await shiftAction("hours",{hours:12,expectedUpdatedAt:editableShift.booking.updatedAt.toISOString()})).body.message,"Shift hours and estimate updated.");
  assert.equal(editableShift.booking.totalPrice.toFixed(2),"480.00");
  assert.equal(editableShift.hoursOverride,true);
  assert.equal(+editableShift.booking.estimatedEndTime-+editableShift.booking.estimatedStartTime,12*3600000);
  editableShift.booking.status="CANCELLED";
  weeklyTx.commercialContractShift={...weeklyTx.commercialContractShift,findFirst:async()=>editableShift,
    update:async({data})=>Object.assign(editableShift,data)};
  assert.equal((await shiftAction("cancellation-reason",{reason:""})).code,400);
  assert.equal((await shiftAction("cancellation-reason",{reason:"Customer cancelled"})).body.message,"Cancellation reason saved.");
  assert.equal(editableShift.cancellationReason,"Customer cancelled");
  console.log("PASS weekly save locks and permissions, individual hours repricing, and commercial cancellation reason.");


  let contractShift = {id:"contract-shift"}, completed = false;
  const completionDb = {
    $transaction: async run => run(completionDb),
    $executeRaw: async () => {},
    $queryRaw: async () => {},
    booking: {
      findUnique: async () => ({id:"booking",status:"CONFIRMED",user:{accountType:"BUSINESS"},payments:[],totalPrice:D(280),commercialContractShift:contractShift}),
      update: async ({data}) => { completed=true;return data; },
    },
    auditLog:{create:async()=>{}},
  };
  const {reviewJob} = load("streamline-backend/src/lib/completedJobs.ts", {"./prisma":{prisma:completionDb}});
  assert.equal((await reviewJob("booking","COMPLETE","Contract shift delivered")).status,"COMPLETED");
  assert(completed);
  contractShift=null;completed=false;
  await assert.rejects(reviewJob("booking","COMPLETE","Ordinary delivery"),/must be paid in full/);
  assert.equal(completed,false);
  console.log("PASS admin can complete a monthly-billed Business contract shift while ordinary Business work still requires payment.");

  const invoiceRoutes = source("streamline-backend/src/routes/invoices.ts");
  assert(invoiceRoutes.slice(invoiceRoutes.indexOf("export async function runInvoiceReminders")).includes("Automatic invoice reminders are disabled"));
  assert(source("streamline-backend/src/lib/monthlyTradeBilling.ts").includes("commercialContractShift: null"));
  assert(!source("streamline-backend/src/lib/commercialContracts.ts").includes("sendEmail"));
  console.log("PASS contract drafts bypass individual billing and automated email reminders.");
})().catch(error=>{console.error(error);process.exitCode=1;});
