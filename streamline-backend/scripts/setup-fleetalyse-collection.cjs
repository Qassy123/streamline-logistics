const fs = require('fs'), path = require('path');
async function setupTrackerCollection(prisma) {
  const statements = fs.readFileSync(path.join(__dirname, 'fleetalyse-collection.sql'), 'utf8').split(/^-- statement\s*$/m).map(s => s.trim()).filter(Boolean);
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(73121217)');
    for (const sql of statements) await tx.$executeRawUnsafe(sql);
  }, { timeout: 30000 });
}
module.exports = { setupTrackerCollection };
if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const { PrismaClient } = require('@prisma/client'), client = new PrismaClient();
  setupTrackerCollection(client).then(() => console.log('Tracker collection tables are ready. Existing bookings, vehicles and locations were not changed.'))
    .catch(() => { console.error('Tracker collection setup failed. Check database access.'); process.exitCode = 1; }).finally(() => client.$disconnect());
}
