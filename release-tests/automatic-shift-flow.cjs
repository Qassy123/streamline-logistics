// Isolated automatic hours and overdue-shift gates. No production or provider calls.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=process.env.FLEET_RELEASE_ROOT||process.cwd(),base=path.join(root,'streamline-backend/src');
const dep=n=>require(require.resolve(n,{paths:[root,root+'/streamline-backend']})),ts=dep('typescript');
function load(file,mocks={}){const filename=path.join(base,file),module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,{module,exports:module.exports,require:n=>mocks[n]||dep(n),Date,Intl,console},{filename});return module.exports;}
class PortalError extends Error{constructor(status,message){super(message);this.status=status;}}
const portal={DriverPortalError:PortalError,ukDateKey:v=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London'}).format(new Date(v))};
const rules=load('lib/dutyRules.ts'),payroll=load('lib/driverPayroll.ts',{'./driverPortal':portal}),hours=load('lib/automaticDutyHours.ts',{'./dutyRules':rules,'./driverPayroll':payroll});
const unfinished=load('lib/unfinishedDriverShifts.ts',{'./driverPortal':portal});
const van={vehicleWeightKg:3500,trailerWeightKg:0,zeroEmission:false},hgv={...van,vehicleWeightKg:7500},created=new Date('2026-01-01T00:00:00Z');
const activity=(kind,a,b)=>({kind,startedAt:new Date(a),endedAt:b?new Date(b):null});
const shift=(a,b,activities)=>({id:'s1',driverId:'d1',revision:1,startedAt:new Date(a),endedAt:b?new Date(b):null,activities});
let count=0;async function test(name,fn){await fn();count++;console.log('PASS '+name);}
(async()=>{
await test('All recorded work is counted; breaks and POA stay separate without manager certification',()=>{
 const s=shift('2026-12-14T06:00:00Z','2026-12-14T15:00:00Z',[activity('DRIVING','2026-12-14T06:00:00Z','2026-12-14T10:00:00Z'),activity('BREAK','2026-12-14T10:00:00Z','2026-12-14T10:45:00Z'),activity('OTHER_WORK','2026-12-14T10:45:00Z','2026-12-14T13:00:00Z'),activity('POA','2026-12-14T13:00:00Z','2026-12-14T15:00:00Z')]);
 const r=hours.automaticDutyHours('2026-12-15T06:00:00Z',van,created,[s]);assert.equal(r.review.currentWeekDriving,240);assert.equal(r.review.currentWeekWork,375);assert.equal(r.review.previousRestMinutes,900);assert.equal(r.issues.length,0);assert.match(r.review.reviewedBy,/System/);
});
await test('An unfinished previous clock-in is never classified as rest',()=>{
 const s=shift('2026-12-14T06:00:00Z',null,[activity('WORK','2026-12-14T06:00:00Z',null)]),r=hours.automaticDutyHours('2026-12-14T09:00:00Z',van,created,[s]);assert.ok(r.issues.some(i=>i.code==='OPEN_SHIFT'));assert.equal(r.review.previousRestMinutes,0);
});
await test('Unclassified on-duty time is conservatively driving; missing activities do not invent breaks',()=>{
 const r=hours.automaticDutyHours('2026-12-15T06:00:00Z',van,created,[shift('2026-12-14T06:00:00Z','2026-12-14T08:00:00Z',[])]);assert.equal(r.review.currentWeekDriving,120);assert.equal(r.review.currentWeekWork,120);
});
await test('Recorded activity overlaps block dispatch instead of being hidden',()=>{
 const r=hours.automaticDutyHours('2026-12-15T06:00:00Z',van,created,[shift('2026-12-14T06:00:00Z','2026-12-14T09:00:00Z',[activity('DRIVING','2026-12-14T06:00:00Z','2026-12-14T08:00:00Z'),activity('OTHER_WORK','2026-12-14T07:00:00Z','2026-12-14T09:00:00Z')])]);assert.ok(r.issues.some(i=>i.code==='SHIFT_DATA'));
});
await test('UK summer fixed weeks split overnight driving at local midnight',()=>{
 const r=hours.automaticDutyHours('2026-07-07T06:00:00Z',van,created,[shift('2026-07-05T22:00:00Z','2026-07-06T00:00:00Z',[activity('DRIVING','2026-07-05T22:00:00Z','2026-07-06T00:00:00Z')])]);assert.equal(r.review.currentWeekDriving,60);assert.equal(r.review.previousWeekDriving,60);
});
await test('The weekly rest deadline is automatically six elapsed days after the latest regular rest',()=>{
 const r=hours.automaticDutyHours('2026-12-15T06:00:00Z',hgv,created,[]);assert.equal(r.review.previousRestMinutes>2700,true);assert.equal(r.review.weeklyRestDeadline,'2026-12-21T06:00:00.000Z');assert.equal(r.issues.length,0);
});
const day='2026-12-13',end=Date.parse(day+'T14:00:00Z'),plan={day,endsAt:new Date(end).toISOString(),vehicleId:'v1',config:{trailerWeightKg:0}};
const record=(kind,payload)=>({driverId:'d1',kind,recordKey:kind+':d1:'+day,payload});
const records=[record('DUTY_PLAN',plan)],job={driverId:'d1',collectionDate:new Date(day),estimatedEndTime:new Date(end),status:'ASSIGNED',driverCompletionReportedAt:null,reference:'SL#350'};
const closed=shift(day+'T06:00:00Z',day+'T14:00:00Z',[]),check={driverId:'d1',vehicleId:'v1',checkDate:day,items:{_SIGNATURE:'signed'}};
await test('Unfinished notification starts exactly two hours after planned finish',()=>{
 assert.equal(Object.keys(unfinished.unfinishedShifts(records,[job],[],end+2*3600000-1)).length,0);const r=unfinished.unfinishedShifts(records,[job],[],end+2*3600000);assert.equal(r.d1[0].date,day);assert.ok(r.d1[0].missing.some(x=>/Clock out/.test(x)));
});
await test('Clocking out alone does not clear missing proof, readings or signatures',()=>{
 const r=unfinished.unfinishedShifts(records,[job],[closed],end+3*3600000,[check]);assert.ok(r.d1[0].missing.some(x=>/timesheet/.test(x)));assert.ok(r.d1[0].missing.some(x=>/mileage/.test(x)));assert.ok(r.d1[0].missing.some(x=>/assigned work/.test(x)));
});
const completeRecords=[...records,record('DUTY_TIMESHEET',{startSignature:'signed',endSignature:'signed',shiftId:'s1',shiftRevision:1}),record('DUTY_FIELDS',{odoStart:'1000',odoEnd:'1100',fuel:'Half',adBlue:'Full',fuelDrawn:'0',adBlueDrawn:'0'})],completed={...job,status:'COMPLETED'};
await test('Completed work, clock-out, signatures, vehicle check and readings clear the notification automatically',()=>{
 assert.equal(Object.keys(unfinished.unfinishedShifts(completeRecords,[completed],[closed],end+3*3600000,[check])).length,0);
});
await test('Amending recorded hours reopens an out-of-date signed timesheet',()=>{
 assert.ok(unfinished.unfinishedShifts(completeRecords,[completed],[{...closed,revision:2}],end+3*3600000,[check]).d1[0].missing.some(x=>/timesheet/.test(x)));
});
await test('Backend assignment guard rejects unfinished shifts and clears after all details are completed',async()=>{
 let done=false;const db={driverOfficeRecord:{findMany:async()=>done?completeRecords:records},booking:{findMany:async()=>[done?completed:job]},driverShift:{findMany:async()=>[closed]},driverVehicleCheck:{findMany:async()=>[check]}};
 await assert.rejects(()=>unfinished.assertNoUnfinishedShift(db,'d1'),/Unfinished shift/);done=true;await unfinished.assertNoUnfinishedShift(db,'d1');
});
await test('Expiry notifications remain separate from unfinished-shift additions',()=>{
 const src=fs.readFileSync(path.join(base,'routes/adminDriverOffice.ts'),'utf8');assert.match(src,/expiryAlerts: driverExpiryAlerts\(driver\)/);assert.match(src,/unfinishedShifts: unfinished\[driver.id\]/);
});
console.log(`${count} automatic shift checks passed.`);
})().catch(e=>{console.error(e);process.exitCode=1;});
