const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
const root = path.resolve(process.env.FLEET_RELEASE_ROOT || process.cwd());
const dep = name => require(require.resolve(name, { paths: [root, root + '/streamline-backend'] }));
const ts = dep('typescript'), bcrypt = dep('bcryptjs');
let driver, sessions, changedBeforeTransaction;
const clone = value => value && { ...value };
const prisma = {
  driver: {
    findFirst: async ({ where }) => clone(where.OR ? driver : driver.sessionToken === where.sessionToken ? driver : null),
    findUnique: async () => clone(driver),
    update: async ({ data }) => { Object.assign(driver, data); return clone(driver); },
    updateMany: async ({ where, data }) => { if (where.sessionToken === driver.sessionToken) Object.assign(driver, data); return { count: 1 }; },
  },
  driverPortalSession: {
    findUnique: async ({ where }) => { const session = sessions.get(where.tokenHash); return session ? { ...session, driver: clone(driver) } : null; },
    create: async ({ data }) => { const session = { id: String(sessions.size), revokedAt: null, ...data }; sessions.set(data.tokenHash, session); return session; },
    updateMany: async ({ where, data }) => { for (const session of sessions.values()) if ((!where.driverId || session.driverId === where.driverId) && (!where.tokenHash || session.tokenHash === where.tokenHash)) Object.assign(session, data); return { count: 1 }; },
    upsert: async ({ where, create }) => { if (!sessions.has(where.tokenHash)) sessions.set(where.tokenHash, { revokedAt: null, ...create }); },
  },
  $queryRaw: async () => [],
  $transaction: async callback => { if (changedBeforeTransaction) { changedBeforeTransaction(); changedBeforeTransaction = null; } return callback(prisma); },
};
function load(file, mocks) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: name => name in mocks ? mocks[name] : dep(name), process: { env: {} }, Date, Buffer, URL, console });
  return module.exports;
}
const portal = load('streamline-backend/src/lib/driverPortal.ts', { './prisma': { prisma }, './deliveryProof': {}, './operationalEvidence': {} });
const router = load('streamline-backend/src/routes/driverAuth.ts', { '../lib/prisma': { prisma }, '../lib/driverPortal': portal, '../lib/driverAttendance': {}, '../lib/email': {} }).default;
async function request(method, path, body = {}, token) {
  const layer = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method.toLowerCase()]);
  assert(layer, path);
  const result = { status: 200 };
  const req = { headers: token ? { authorization: 'Bearer ' + token } : {}, body, ip: 'test-' + Math.random(), socket: {} };
  const res = { setHeader() {}, status(value) { result.status = value; return res; }, json(value) { result.body = value; return res; } };
  await layer.route.stack[0].handle(req, res);
  return result;
}
function reset(required = true) {
  driver = { id: 'driver1', name: 'Test Driver', username: 'driver', email: 'driver@example.test', password: bcrypt.hashSync('OfficePassword1', 4), active: true, status: 'ACTIVE', sessionToken: null, mustChangePassword: required, phone: null, vehicle: null, vehicleId: null, portalOnDuty: false, availability: 'OFFLINE' };
  sessions = new Map();
}
let count = 0;
async function test(name, fn) { reset(); await fn(); count++; console.log('PASS ' + name); }
const login = () => request('POST', '/login', { login: 'driver', password: 'OfficePassword1' });
(async () => {
  await test('Office password signs in but cannot authenticate operational requests', async () => {
    const result = await login(); assert.equal(result.status, 200); assert.equal(result.body.driver.mustChangePassword, true);
    const token = result.body.token; assert.equal(await portal.authenticateDriver('Bearer ' + token), null);
    const me = await request('GET', '/me', {}, token); assert.equal(me.status, 200); assert.equal(me.body.driver.mustChangePassword, true); assert.equal('password' in me.body.driver, false);
    assert.equal((await request('PATCH', '/availability', { availability: 'AVAILABLE' }, token)).status, 401);
  });
  await test('Incorrect temporary password, weak password and reused password leave setup locked', async () => {
    const token = (await login()).body.token;
    for (const body of [{ currentPassword: 'wrong', password: 'PersonalPassword2' }, { currentPassword: 'OfficePassword1', password: 'short' }, { currentPassword: 'OfficePassword1', password: 'OfficePassword1' }]) assert.equal((await request('PATCH', '/password', body, token)).status, 400);
    assert.equal(driver.mustChangePassword, true); assert.equal(await portal.authenticateDriver('Bearer ' + token), null);
  });
  await test('Personal password unlocks the next login and revokes all temporary sessions', async () => {
    const token = (await login()).body.token, other = (await login()).body.token;
    const result = await request('PATCH', '/password', { currentPassword: 'OfficePassword1', password: 'PersonalPassword2' }, token);
    assert.equal(result.status, 200); assert.equal(result.body.requiresSignIn, true); assert.equal(driver.mustChangePassword, false); assert(await bcrypt.compare('PersonalPassword2', driver.password));
    for (const value of [token, other]) assert.equal(await portal.authenticateDriver('Bearer ' + value, true), null);
    assert.equal((await login()).status, 401);
    const next = await request('POST', '/login', { login: 'driver', password: 'PersonalPassword2' }); assert.equal(next.status, 200); assert.equal(next.body.driver.mustChangePassword, false); assert.equal((await portal.authenticateDriver('Bearer ' + next.body.token)).id, driver.id);
  });
  await test('A concurrent office password reset cannot be overwritten by an old setup request', async () => {
    const token = (await login()).body.token;
    changedBeforeTransaction = () => { driver.password = bcrypt.hashSync('DifferentOfficePassword', 4); };
    assert.equal((await request('PATCH', '/password', { currentPassword: 'OfficePassword1', password: 'PersonalPassword2' }, token)).status, 409);
    assert.equal(driver.mustChangePassword, true); assert(await bcrypt.compare('DifferentOfficePassword', driver.password));
  });
  await test('Existing drivers keep normal access; inactive and expired sessions remain rejected', async () => {
    reset(false); const token = (await login()).body.token;
    assert.equal((await portal.authenticateDriver('Bearer ' + token)).id, driver.id);
    driver.active = false; assert.equal(await portal.authenticateDriver('Bearer ' + token, true), null); driver.active = true;
    sessions.get(portal.sessionHash(token)).expiresAt = new Date(0); assert.equal(await portal.authenticateDriver('Bearer ' + token, true), null);
  });
  await test('Legacy sessions cannot bypass the first-login requirement', async () => {
    driver.sessionToken = 'a'.repeat(64); assert.equal(await portal.authenticateDriver('Bearer ' + driver.sessionToken), null);
    assert.equal((await portal.authenticateDriver('Bearer ' + driver.sessionToken, true)).mustChangePassword, true);
    assert.equal(await portal.authenticateDriver('Bearer ' + driver.sessionToken), null);
  });
  console.log(count + ' driver password setup checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
