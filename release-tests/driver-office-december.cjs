// December workflow checks use isolated persistence and providers. No production records or messages.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = process.env.FLEET_RELEASE_ROOT || process.cwd();
const dep = n => require(require.resolve(n, { paths: n === '@prisma/client' ? [path.join(root, 'streamline-backend')] : [root, path.join(root, 'streamline-backend')] }));
const ts = dep('typescript'), prismaTypes = dep('@prisma/client');
function loader(mocks) {
  const cache = new Map();
  function load(rel) {
    if (cache.has(rel)) return cache.get(rel).exports;
    const module = { exports: {} }; cache.set(rel, module);
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, {
      module, exports: module.exports, Buffer, Date, Intl, URL, URLSearchParams, AbortSignal, console, crypto: require('node:crypto').webcrypto,
      process: { env: {} }, require: n => mocks[n] || (n.startsWith('.') ? load(path.posix.normalize(path.posix.join(path.posix.dirname(rel), n)) + '.ts') : dep(n)),
    }); return module.exports;
  } return load;
}
class PortalError extends Error { constructor(status, message) { super(message); this.status = status; } }
let record, releaseCalls = [], audits = [], bookings = [], query;
const tx = {
  $queryRaw: async () => [], $executeRaw: async () => 0,
  booking: { findUniqueOrThrow: async () => record, update: async ({ data }) => Object.assign(record, data), count: async () => 0, findMany: async ({ where }) => { query = where; return bookings.filter(b => b.driverCompletionReportedAt && b.status === 'IN_PROGRESS'); } },
  vehicleReservation: { updateMany: async args => { releaseCalls.push(args); return { count: 1 }; } },
  bookingTrackingEvent: { create: async () => ({}) }, auditLog: { create: async r => audits.push(r) },
  driver: { findUnique: async () => ({ id: 'driver' }), update: async () => ({}) }, vehicle: { updateMany: async () => ({ count: 1 }) },
};
const db = { ...tx, driverOfficeRecord: { findMany: async () => [] }, $transaction: async work => work(tx) };
const portal = { DriverPortalError: PortalError, reconcileDriverActivity: async () => {}, text: v => typeof v === 'string' ? v.trim() : '', ukDateKey: d => new Date(d).toISOString().slice(0, 10) };
const load = loader({ './prisma': { prisma: db }, '../lib/prisma': { prisma: db }, './driverPortal': portal, '../lib/driverPortal': portal,
  './fleetOperations': { fleetMutation: async () => {} } });
const office = load('streamline-backend/src/lib/driverOffice.ts');
const rules = load('streamline-backend/src/lib/driverOfficeRules.ts');
let count = 0;
async function test(name, fn) { await fn(); console.log('PASS ' + name); count++; }
(async () => {
  await test('Profile stores every requested document slot and accepts partial uploads without inventing documents', () => {
    const p = office.officeProfileSchema.parse({ firstName: 'Test', lastName: 'Driver', email: 'test@example.com', licenceGroups: ['B'], documents: { licenceFront: 'upload-id' }, licenceIssueNumber: '12', nationalInsuranceNumber: 'TEST' });
    assert.equal(p.documents.licenceFront, 'upload-id'); assert.equal(p.licenceIssueNumber, '12'); assert.equal(p.nationalInsuranceNumber, 'TEST');
  });
  await test('Invalid calendar dates and reversed document validity are rejected cleanly', () => {
    const p = { firstName: 'Test', lastName: 'Driver', email: 'test@example.com', licenceGroups: ['B'] };
    assert.equal(office.officeProfileSchema.safeParse({ ...p, dateOfBirth: '2026-99-99' }).success, false);
    assert.equal(office.officeProfileSchema.safeParse({ ...p, licenceValidFrom: '2027-01-01', licenceExpiry: '2026-01-01' }).success, false);
  });
  await test('Licence selection permits only explicitly eligible categories; unknown legacy licences require office review', () => {
    assert(rules.licensedFor(['B'], 'Small Van')); assert(!rules.licensedFor(['B'], '7.5T'));
    assert(rules.licensedFor(['C1'], '7.5T')); assert(!rules.licensedFor(['C1'], 'Class 2'));
    assert(rules.licensedFor(['CE'], 'Class 1 (C+E)')); assert(rules.licensedFor(['CE'], 'Small Van'));
    assert(!rules.licensedFor([], 'Small Van')); assert.equal(rules.profileGroups(null, 'Unknown licence').length, 0);
  });
  await test('Overnight 20:00–08:00 splits into four day hours and eight night hours', () => {
    const t = office.timeTotals([{ day: '2026-12-11', start: '20:00', finish: '08:00', breakMinutes: 0 }], 15, 18);
    assert.equal(t.dayMinutes, 240); assert.equal(t.nightMinutes, 480); assert.equal(t.totalHours, 12); assert.equal(t.gross, 204);
  });
  await test('Night boundaries 22:00 and 06:00 apply precisely; day off contributes nothing', () => {
    assert.equal(office.timeTotals([{ day: '2026-12-11', start: '22:00', finish: '06:00', breakMinutes: 0 }], 15, 18).gross, 144);
    assert.equal(office.timeTotals([{ day: '2026-12-11', start: '', finish: '', breakMinutes: 0 }], 15, 18).gross, 0);
    assert.equal(office.timeTotals([{ day: '2026-12-11', start: '06:00', finish: '22:00', breakMinutes: 60 }], 15, 18).totalHours, 15);
  });
  await test('Incomplete times, ambiguous equal start/end and excessive breaks cannot be submitted', () => {
    for (const row of [{ start: '08:00', finish: '', breakMinutes: 0 }, { start: '08:00', finish: '08:00', breakMinutes: 0 }, { start: '08:00', finish: '09:00', breakMinutes: 60 }]) assert.throws(() => office.timeTotals([{ day: '2026-12-11', ...row }], 15, 18), PortalError);
  });
  await test('Six-hour deadline is anchored to planned collection, not delivery completion', () => {
    assert.equal(office.businessDueAt({ collectionDate: new Date('2026-12-11'), collectionWindow: '09:00-11:00', estimatedStartTime: new Date('2026-12-11T09:00Z') }).toISOString(), '2026-12-11T15:00:00.000Z');
  });
  await test('Office completion cancels only its own reservation, retains assignment history and records review', async () => {
    record = { id: 'b', status: 'IN_PROGRESS', driverId: 'driver', vehicleId: 'van', trackingEndedAt: null };
    releaseCalls = []; audits = []; await office.completeOfficeBooking(tx, 'b', 'Office');
    assert.equal(record.status, 'COMPLETED'); assert(record.officeCompletedAt); assert.equal(record.driverId, 'driver'); assert.equal(releaseCalls[0].where.bookingId, 'b'); assert.equal(audits.length, 1);
    await office.completeOfficeBooking(tx, 'b', 'Office'); assert.equal(audits.length, 1);
  });
  await test('Cancelled work cannot be completed through office review', async () => { record = { id: 'b', status: 'CANCELLED' }; await assert.rejects(() => office.completeOfficeBooking(tx, 'b', 'Office'), e => e.status === 409); });
  await test('Automatic sweep only examines driver-reported finished business jobs', async () => {
    bookings = [{ id: 'b', status: 'IN_PROGRESS', driverCompletionReportedAt: new Date(), collectionDate: new Date('2099-01-01'), collectionWindow: '09:00-11:00', estimatedStartTime: new Date('2099-01-01T09:00Z') }];
    await office.processOfficeCompletions(); assert.equal(query.driverCompletionReportedAt.not, null); assert(query.AND.length); assert.equal(record.status, 'CANCELLED');
  });
  const routes = new Map(), router = { use() {}, get(p, h) { routes.set('GET ' + p, h); }, post(p, h) { routes.set('POST ' + p, h); }, delete(p, h) { routes.set('DELETE ' + p, h); } };
  let role = 'SUPER_ADMIN';
  const routeLoad = loader({ express: { Router: () => router }, '../lib/prisma': { prisma: db }, '../lib/adminAccess': { payrollRoles: ['SUPER_ADMIN', 'OFFICE_MANAGER', 'ACCOUNTS'], requireStaff: async (_req, roles) => { if (!roles.includes(role)) throw new PortalError(403, 'Permission denied'); return { id: 'admin', name: 'Admin', role }; } }, '../lib/driverPortal': portal,
    '../lib/fleetOperations': {}, '../lib/driverAttendance': {}, '../lib/fleetAvailability': {}, '../lib/driverOffice': office, '../lib/driverAssignmentSms': { driverSmsReady: () => false }, '../lib/operationalSheets': {}, '../lib/driverOfficePdf': {} });
  routeLoad('streamline-backend/src/routes/adminDriverOffice.ts');
  async function call(key, req = {}) { let status = 200, body; const res = { setHeader() {}, status(n) { status = n; return res; }, json(v) { body = v; return res; } }; await routes.get(key)({ params: { driverId: 'driver' }, query: {}, body: {}, ...req }, res); return { status, body }; }
  await test('Queue badges count all six queues and move assigned and completed work without counting cancelled jobs', async () => {
    role = 'SUPER_ADMIN';
    const originalCount = db.booking.count;
    const items = [
      { commercial: false, status: 'CONFIRMED', driverId: null },
      { commercial: false, status: 'CANCELLED', driverId: null },
      { commercial: true, status: 'CONFIRMED', driverId: null },
      { commercial: true, status: 'ASSIGNED', driverId: 'driver' },
      { commercial: true, status: 'COMPLETED', driverId: 'driver' },
    ];
    db.booking.count = async ({ where }) => items.filter(b => {
      const commercial = where.AND[0] === office.commercialWhere;
      assert(commercial || where.AND[0] === office.businessWhere);
      return b.commercial === commercial && (typeof where.status === 'string' ? b.status === where.status : where.status.in.includes(b.status)) &&
        (where.driverId === undefined || (where.driverId === null ? b.driverId === null : b.driverId !== null));
    }).length;
    try {
      let r = await call('GET /queue-counts');
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(JSON.stringify(r.body.counts)), { 'business-allocate': 1, 'business-transit': 0, 'business-completed': 0, 'commercial-allocate': 1, 'commercial-progress': 1, 'commercial-completed': 1 });
      items[0].driverId = 'driver'; // Assignment reserves work before driver acceptance.
      r = await call('GET /queue-counts');
      assert.equal(r.body.counts['business-allocate'], 0); assert.equal(r.body.counts['business-transit'], 1);
      items[0].status = 'COMPLETED';
      r = await call('GET /queue-counts');
      assert.equal(r.body.counts['business-transit'], 0); assert.equal(r.body.counts['business-completed'], 1);
      const queue = await call('GET /queues', { query: { section: 'business-completed' } });
      assert.equal(queue.body.total, r.body.counts['business-completed']);
    } finally { db.booking.count = originalCount; }
  });
  await test('Checking completed work clears only its notification and persists for other office users', async () => {
    role = 'SUPER_ADMIN';
    const original = { record: db.driverOfficeRecord, count: db.booking.count, findFirst: db.booking.findFirst, findMany: db.booking.findMany };
    const saved = new Map();
    const items = [{ id: 'business-done', commercial: false, status: 'COMPLETED' }, { id: 'commercial-done', commercial: true, status: 'COMPLETED' }, { id: 'business-active', commercial: false, status: 'IN_PROGRESS', driverId: 'driver' }];
    const matches = (b, where) => b.commercial === (where.AND[0] === office.commercialWhere) && (typeof where.status === 'string' ? b.status === where.status : where.status.in.includes(b.status)) && !where.id?.notIn.includes(b.id);
    db.driverOfficeRecord = {
      findMany: async ({ where }) => [...saved.values()].filter(r => r.kind === where.kind && (!where.bookingId.in || where.bookingId.in.includes(r.bookingId))),
      upsert: async ({ where, create, update }) => { assert.equal(Object.keys(update).length, 0); if (!saved.has(where.recordKey)) saved.set(where.recordKey, create); return saved.get(where.recordKey); },
    };
    db.booking.count = async ({ where }) => items.filter(b => matches(b, where)).length;
    db.booking.findFirst = async ({ where }) => {
      assert.equal(where.status, 'COMPLETED'); assert.equal(where.OR.length, 2);
      return items.find(b => b.id === where.id && b.status === where.status) || null;
    };
    db.booking.findMany = async ({ where }) => where.driverCompletionReportedAt ? [] : items.filter(b => matches(b, where));
    try {
      assert.equal((await call('GET /queue-counts')).body.counts['business-completed'], 1);
      assert.equal((await call('POST /completed/:id/check', { params: { id: 'business-done' } })).status, 200);
      let r = await call('GET /queue-counts');
      assert.equal(r.body.counts['business-completed'], 0); assert.equal(r.body.counts['commercial-completed'], 1);
      assert.equal(r.body.counts['business-transit'], 1);
      role = 'DISPATCHER';
      assert.equal((await call('GET /queue-counts')).body.counts['business-completed'], 0);
      let queue = await call('GET /queues', { query: { section: 'business-completed' } });
      assert.equal(queue.body.total, 1); assert.equal(queue.body.bookings.length, 1); assert.equal(queue.body.bookings[0].completionChecked, true);
      await call('POST /completed/:id/check', { params: { id: 'business-done' } }); assert.equal(saved.size, 1, 'Repeated checks are idempotent');
      await call('POST /completed/:id/check', { params: { id: 'commercial-done' } });
      assert.equal((await call('GET /queue-counts')).body.counts['commercial-completed'], 0);
      items.push({ id: 'new-business-done', commercial: false, status: 'COMPLETED' });
      assert.equal((await call('GET /queue-counts')).body.counts['business-completed'], 1);
      queue = await call('GET /queues', { query: { section: 'business-completed' } });
      assert.equal(queue.body.total, 2); assert.equal(queue.body.bookings[1].completionChecked, false);
      assert.equal((await call('POST /completed/:id/check', { params: { id: 'business-active' } })).status, 404);
      assert.equal((await call('POST /completed/:id/check', { params: { id: 'missing' } })).status, 404);
      assert.equal(saved.size, 2); assert.equal(items[0].status, 'COMPLETED');
      assert.equal([...saved.values()][0].createdBy, 'admin');
      role = 'READ_ONLY'; assert.equal((await call('POST /completed/:id/check', { params: { id: 'business-done' } })).status, 403);
    } finally { db.driverOfficeRecord = original.record; db.booking.count = original.count; db.booking.findFirst = original.findFirst; db.booking.findMany = original.findMany; role = 'SUPER_ADMIN'; }
  });
  await test('Queue counts reject staff without dispatch access', async () => {
    for (const value of ['READ_ONLY', 'ACCOUNTS']) { role = value; assert.equal((await call('GET /queue-counts')).status, 403); }
    role = 'DISPATCHER'; assert.equal((await call('GET /queue-counts')).status, 200);
  });
  await test('Delivery proof account dropdown includes all accounts and selects only account labels', async () => {
    role = 'SUPER_ADMIN'; const originalUser = db.user;
    db.user = { findMany: async args => {
      assert.equal(args.take, undefined, 'Account list must not silently truncate');
      assert.deepEqual(Object.keys(args.select).sort(), ['accountNumber', 'companyName', 'id', 'name']);
      return [{ id: 'customer-a', name: 'Customer A', companyName: null, accountNumber: 'SL-01' }, { id: 'customer-b', name: 'Customer B', companyName: 'Company B', accountNumber: 'SL-02' }];
    } };
    try { const r = await call('GET /proof-accounts'); assert.equal(r.status, 200); assert.equal(r.body.accounts.length, 2); }
    finally { db.user = originalUser; }
  });
  await test('Selected delivery proof account scopes both paginated results and totals while retaining reference search', async () => {
    role = 'SUPER_ADMIN'; const findMany = db.booking.findMany, countBookings = db.booking.count;
    let listWhere, totalWhere, listSkip;
    db.booking.findMany = async args => { listWhere = args.where; listSkip = args.skip; return []; };
    db.booking.count = async args => { totalWhere = args.where; return 51; };
    try {
      const r = await call('GET /proof', { query: { customerId: 'customer-a', q: 'SL#342', page: '2' } });
      assert.equal(r.status, 200); assert.equal(r.body.pages, 2); assert.equal(listSkip, 50);
      assert.equal(listWhere.userId, 'customer-a'); assert.equal(totalWhere.userId, 'customer-a');
      assert.equal(listWhere.OR[0].reference.contains, 'SL#342');
      assert(listWhere.AND[0].OR.some(v => v.pod));
      const all = await call('GET /proof', { query: {} }); assert.equal(all.status, 200); assert.equal(listWhere.userId, undefined); assert.equal(listSkip, 0);
    } finally { db.booking.findMany = findMany; db.booking.count = countBookings; }
  });
  await test('Delivery proof account list requires dispatch permissions', async () => {
    role = 'READ_ONLY'; assert.equal((await call('GET /proof-accounts')).status, 403); role = 'SUPER_ADMIN';
  });
  await test('Dispatcher and read-only users cannot access employee pay rates', async () => { for (const value of ['DISPATCHER', 'READ_ONLY']) { role = value; assert.equal((await call('GET /pay-rates')).status, 403); } });
  await test('Official payroll/HMRC never reports success before employer/provider setup', async () => { role = 'SUPER_ADMIN'; const r = await call('POST /payroll/:driverId/submit'); assert.equal(r.status, 503); assert.match(r.body.error, /PAYE registration/); });
  await test('Timesheet API rejects a non-Monday week before any persistence', async () => {
    db.driver.findUniqueOrThrow = async () => ({ id: 'driver', name: 'Test Driver' });
    const r = await call('POST /timesheets/:driverId', { body: { week: '2026-12-08', rateId: 'rate', submitted: true, revision: 0, rows: Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-${String(8 + i).padStart(2, '0')}`, start: '', finish: '', breakMinutes: 0 })) } }); assert.equal(r.status, 400); assert.match(r.body.error, /Monday/);
  });
  await test('Customer proof route enforces account ownership and returns no office sheets', () => {
    const src = fs.readFileSync(path.join(root, 'streamline-backend/src/routes/bookings.ts'), 'utf8');
    const route = src.slice(src.indexOf('router.get("/me/:bookingId/delivery-proof"'), src.indexOf('router.get("/me",'));
    assert.match(route, /userId: user.id, status: "COMPLETED"/); assert(!route.includes('officeProfile')); assert(!route.includes('driverOfficeRecord'));
  });
  let trackingQuery, routeCalls = 0, failRouting = false;
  const now = new Date(), assignedAt = new Date(+now - 60000);
  const trackingBooking = { id: 'tracked', reference: 'SL-TRACKED', userId: 'owner', status: 'IN_PROGRESS', driverId: 'driver', vehicleId: 'van', driverAssignedAt: assignedAt, trackingStartedAt: assignedAt, trackingEndedAt: null,
    driver: { id: 'driver', name: 'Driver', active: true, portalOnDuty: true, vehicleId: 'van' }, vehicle: { registration: 'TEST' },
    driverLocations: [{ driverId: 'driver', vehicleId: 'van', assignedAtSnapshot: assignedAt, latitude: 52, longitude: -1, createdAt: now, capturedAt: now }],
    driverStops: [{ id: 'first', status: 'COMPLETED', label: 'Collection', address: 'Depot', completedAt: now }, { id: 'second', status: 'PENDING', label: 'Drop 1', address: 'One' }, { id: 'third', status: 'PENDING', label: 'Drop 2', address: 'Two' }] };
  const trackerApi = load('streamline-backend/src/lib/fleetalyse.ts');
  const trackingLoad = loader({ './fleetalyse': { ...trackerApi, readFleetalyse: async () => ({ status: 'CONNECTED', message: '', checkedAt: now.toISOString(), units: trackerApi.parseTrackerUnits({ data: { units: [{ unit_id: 1, number: 'TEST', lat: 52, lng: -1, speed: 0, last_update: now.toISOString(), state: { name: 'standing' } }] } }) }) }, './prisma': { prisma: { booking: { findFirst: async ({ where }) => { trackingQuery = where; return !where.userId || where.userId === 'owner' ? trackingBooking : null; } }, driverShift: { findFirst: async () => ({ id: 'shift' }) } } },
    './googleMaps': { geocodeGoogleAddress: async () => ({ coordinates: [-1, 52] }), calculateGoogleRoute: async () => { routeCalls++; if (failRouting) throw Error('Unavailable'); return { durationSeconds: 600 }; } } });
  const tracker = trackingLoad('streamline-backend/src/lib/driverOfficeTracking.ts');
  await test('Live progress is customer-scoped and gives cumulative ETAs for remaining stops only', async () => {
    await assert.rejects(() => tracker.officeTracking('tracked', 'other-customer'), e => e.status === 404); assert.equal(trackingQuery.userId, 'other-customer');
    const value = await tracker.officeTracking('tracked', 'owner'); assert(value.trackingLive); assert.equal(value.stops[0].estimate, null); assert.equal(value.stops[1].estimate.minutes, 10); assert.equal(value.stops[2].estimate.minutes, 20);
    await tracker.officeTracking('tracked', 'owner'); assert.equal(routeCalls, 2, 'Unchanged route reuses its short cache');
  });
  await test('Off-duty customer tracking hides location and stops generating arrival estimates', async () => {
    trackingBooking.driver.portalOnDuty = false; const before = routeCalls; const value = await tracker.officeTracking('tracked', 'owner');
    assert.equal(value.latestLocation, null); assert.equal(value.trackingLive, false); assert(value.stops.every(s => !s.estimate)); assert.equal(routeCalls, before); trackingBooking.driver.portalOnDuty = true;
  });
  await test('Routing failure returns an explicit unavailable estimate without fabricated arrival times', async () => {
    failRouting = true; trackingBooking.driverStops[1].address = 'Changed destination'; const value = await tracker.officeTracking('tracked', 'owner');
    assert.match(value.estimateError, /unavailable/); assert(value.stops.every(s => !s.estimate));
  });
  const pdf = load('streamline-backend/src/lib/driverOfficePdf.ts');
  await test('Uploaded interactive PDF template autofills named fields and retains its original page plus details', async () => {
    const { PDFDocument } = dep('pdf-lib'); const t = await PDFDocument.create(); const p = t.addPage(); const f = t.getForm().createTextField('driverName'); f.addToPage(p); const d = await PDFDocument.create(); d.addPage();
    const result = await pdf.combineOfficeTemplate(Buffer.from(await d.save()), Buffer.from(await t.save()), 'application/pdf', { drivername: 'Test Driver' });
    const reopened = await PDFDocument.load(result); assert.equal(reopened.getPageCount(), 2); assert.equal(reopened.getForm().getFields().length, 0);
  });
  console.log(`${count} December driver office checks passed. No production database, SMS or HMRC calls.`);
})().catch(e => { console.error(e); process.exitCode = 1; });
