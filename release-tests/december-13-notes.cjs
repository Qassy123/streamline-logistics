// PDF changes only. Isolated storage, accounts and document providers; no live emails or records.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=process.cwd(),dep=n=>require(require.resolve(n,{paths:[root,root+'/streamline-backend']})),ts=dep('typescript');
function loader(mocks={},extra={}){const cache=new Map();function load(rel){if(cache.has(rel))return cache.get(rel).exports;const m={exports:{}};cache.set(rel,m);vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,rel),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:n=>mocks[n]||(n.startsWith('.')?load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),n))+'.ts'):dep(n)),Date,Intl,Buffer,URL,AbortSignal,console,process:{env:{}},...extra});return m.exports;}return load;}
let checks=0;async function test(name,fn){await fn();checks++;console.log('PASS '+name);}
(async()=>{
const rules=loader()('streamline-backend/src/lib/driverOfficeRules.ts'),now=new Date('2026-12-13T12:00:00Z');
await test('Expiry dates include the full 30-day boundary, overdue and legacy dates; inactive drivers are excluded',()=>{
 const driver={active:true,officeProfile:{licenceExpiry:'2027-01-12',dqcExpiry:'2027-01-13',tachoExpiry:'2026-12-12'},licenceExpiryDate:null};
 const a=rules.driverExpiryAlerts(driver,now);assert.equal(a.length,2);assert(a.some(v=>v.document==='Driving licence'));assert(a.some(v=>v.expired));
 assert.equal(rules.driverExpiryAlerts({...driver,active:false},now).length,0);
 assert.equal(rules.driverExpiryAlerts({...driver,officeProfile:null,licenceExpiryDate:new Date('2026-12-20T00:00:00Z')},now).length,1);
});
const data=new Map(),window={localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
const drafts=loader({}, {window})('lib/quoteDraftCompletion.ts');
await test('Unpaid quote keeps all form details; paying removes only the bound draft and route prefill',()=>{
 data.set('streamline_quote_form_draft','public draft');data.set('streamline_saved_route_prefill','route');drafts.rememberQuoteDraft('q1');
 assert.equal(data.get('streamline_quote_form_draft'),'public draft');
 drafts.clearPaidQuoteDraft('q1');assert(!data.has('streamline_quote_form_draft'));assert(!data.has('streamline_saved_route_prefill'));
});
await test('Paying an earlier quote preserves a newer form, another admin account and unrelated browser data',()=>{
 data.set('streamline_quote_form_draft','old');drafts.rememberQuoteDraft('old');data.set('streamline_quote_form_draft','new');
 data.set('streamline_auth_token','keep');data.set('streamline_admin_quote_form_draft_a','admin A');data.set('streamline_admin_quote_form_draft_b','admin B');
 drafts.rememberQuoteDraft('admin-a','streamline_admin_quote_form_draft_a','streamline_admin_saved_route_prefill_a');
 drafts.clearPaidQuoteDraft('old');assert.equal(data.get('streamline_quote_form_draft'),'new');
 drafts.clearPaidQuoteDraft('admin-a');assert(!data.has('streamline_admin_quote_form_draft_a'));assert.equal(data.get('streamline_admin_quote_form_draft_b'),'admin B');assert.equal(data.get('streamline_auth_token'),'keep');
 drafts.clearPaidQuoteDraft('missing');assert.equal(data.get('streamline_quote_form_draft'),'new');
});
await test('Unavailable browser storage never prevents booking or confirmed-payment navigation',()=>{
 const bad=loader({}, {window:{localStorage:{getItem(){throw Error('blocked');}}}})('lib/quoteDraftCompletion.ts');assert.doesNotThrow(()=>bad.rememberQuoteDraft('q'));assert.doesNotThrow(()=>bad.clearPaidQuoteDraft('q'));
});
await test('Verified admin cleanup preserves the admin return and removes only the confirmed draft',()=>{
 data.set('streamline_admin_quote_form_draft_a','paid admin form');drafts.rememberQuoteDraft('confirmed-admin','streamline_admin_quote_form_draft_a','streamline_admin_saved_route_prefill_a');
 let target;const component=loader({'react':{...dep('react'),useEffect:fn=>fn()},'next/navigation':{useRouter:()=>({replace:value=>{target=value;}})},'@/lib/quoteDraftCompletion':drafts})('components/account/ConfirmedQuoteDraftCleanup.tsx').default;
 component({quoteId:'confirmed-admin',returnTo:'/admin/bookings?date=2026-12-13'});assert.equal(target,'/admin/bookings?date=2026-12-13');assert(!data.has('streamline_admin_quote_form_draft_a'));assert.equal(data.get('streamline_admin_quote_form_draft_b'),'admin B');
});
await test('Restoring an old form after payment resets it, while unpaid and newer forms are preserved',()=>{
 const listeners=new Map();let reloads=0;
 window.addEventListener=(name,fn)=>listeners.set(name,fn);window.removeEventListener=()=>{};window.location={reload:()=>{reloads++;}};
 const hook=loader({'react':{useEffect:fn=>fn()}},{window})('lib/usePaidQuoteDraftReset.ts');
 data.set('streamline_quote_form_draft','to-pay');drafts.rememberQuoteDraft('back-test');hook.usePaidQuoteDraftReset('streamline_quote_form_draft');listeners.get('pageshow')();assert.equal(reloads,0);
 drafts.clearPaidQuoteDraft('back-test');listeners.get('pageshow')();assert.equal(reloads,1);
 data.set('streamline_quote_form_draft','second');drafts.rememberQuoteDraft('second');hook.usePaidQuoteDraftReset('streamline_quote_form_draft');drafts.clearPaidQuoteDraft('second');data.set('streamline_quote_form_draft','newer work');listeners.get('focus')();assert.equal(reloads,1);
});
let actor={id:'owner',name:'Owner',role:'SUPER_ADMIN'},staff=[],files=[],sessionsRevoked=0;
const db={$queryRaw:async()=>[],driverOfficeRecord:{findMany:async({where})=>files.filter(v=>where.id.in.includes(v.id)&&v.kind===where.kind),findUniqueOrThrow:async({where})=>files.find(v=>v.id===where.id),update:async({where,data})=>Object.assign(files.find(v=>v.id===where.id),data)},
 adminUser:{findUnique:async({where,select})=>{const a=staff.find(v=>where.id?v.id===where.id:v.email===where.email);if(!a)return null;const result={};for(const k of Object.keys(select))if(select[k])result[k]=a[k];return result;},findFirst:async({where})=>staff.find(v=>v.username?.toLowerCase()===where.username.equals.toLowerCase()&&v.id!==where.id?.not)||null,create:async({data})=>{const a={id:'staff-'+staff.length,...data};staff.push(a);return a;},update:async({where,data})=>{const a=staff.find(v=>v.id===where.id);for(const[k,v]of Object.entries(data))if(v!==undefined)a[k]=v;return a;}},
 adminSession:{deleteMany:async()=>{sessionsRevoked++;}},auditLog:{create:async()=>({})}};db.$transaction=fn=>fn(db);
const routes=new Map(),router={use(){},get:(p,h)=>routes.set('GET '+p,h),post:(p,h)=>routes.set('POST '+p,h),patch:(p,h)=>routes.set('PATCH '+p,h),delete:(p,h)=>routes.set('DELETE '+p,h)};
const load=loader({'../lib/prisma':{prisma:db},'./prisma':{prisma:db},'../lib/centralAdmin':{centralAdminAccess:()=>({authorised:true,admin:actor})},'./centralAdmin':{centralAdminAccess:()=>({authorised:true,admin:actor})},express:{Router:()=>router}});
const profile=load('streamline-backend/src/lib/adminStaffProfile.ts');load('streamline-backend/src/routes/adminPermissions.ts');
async function call(key,body={},id){let status=200,result;const res={setHeader(){},status(v){status=v;return res;},json(v){result=v;return res;}};await routes.get(key)({body,params:{id}},res);return{status,body:result};}
const details={title:'Mr',firstName:'Office',lastName:'Worker',dateOfBirth:'1990-01-01',licenceNumber:'LICENCE',licenceIssueNumber:'01',addressLine1:'1 Test Road',town:'Birmingham',county:'West Midlands',postcode:'B1 1AA',nationalInsuranceNumber:'TEST',phone:'07000000000',nextOfKin:'Family',relationship:'Sibling',nextOfKinPhone:'07000000001',employmentStatus:'ACTIVE',documents:{passportPicture:'doc1'}};
await test('Office worker profile validates real dates and rejects unknown document ownership or incorrect slots',async()=>{
 assert.equal(profile.staffProfileSchema.safeParse({...details,dateOfBirth:'2026-02-30'}).success,false);
 files=[{id:'doc1',kind:'STAFF_DOCUMENT',createdBy:'owner',payload:{slot:'passportPicture',staffId:''}}];
 assert.equal((await profile.validateStaffProfile(db,details,null,'owner')).nationalInsuranceNumber,'TEST');
 await assert.rejects(()=>profile.validateStaffProfile(db,details,null,'other'));
 await assert.rejects(()=>profile.validateStaffProfile(db,{...details,documents:{proofOfNI:'doc1'}},null,'owner'));
});
await test('Creating office staff saves the requested fields and binds private documents without changing roles or first-login setup',async()=>{
 const r=await call('POST /',{name:'Office Worker',email:'office@example.test',username:'office.worker',password:'InitialPassword123',role:'DISPATCHER',active:true,staffProfile:details});
 assert.equal(r.status,201);assert.equal(staff[0].staffProfile.town,'Birmingham');assert.equal(staff[0].username,'office.worker');assert.equal(staff[0].mustSetup,true);assert.equal(staff[0].role,'DISPATCHER');assert.notEqual(staff[0].passwordHash,'InitialPassword123');assert.equal(files[0].payload.staffId,staff[0].id);
 const saved=await call('GET /:id',{},staff[0].id);assert.equal(saved.body.admin.staffProfile.documents.passportPicture,'doc1');assert.equal(saved.body.admin.passwordHash,undefined);
});
await test('Updating office staff preserves details, supports suspended employment and revokes existing sessions',async()=>{
 const r=await call('PATCH /:id',{name:'Office Worker',role:'DISPATCHER',active:true,staffProfile:{...details,employmentStatus:'SUSPENDED'}},staff[0].id);assert.equal(r.status,200);assert.equal(staff[0].active,false);assert.equal(sessionsRevoked,1);assert.equal(staff[0].staffProfile.postcode,'B1 1AA');
});
await test('Staff documents cannot be reused for another worker and cannot be viewed by dispatch staff',async()=>{
 await assert.rejects(()=>profile.validateStaffProfile(db,details,'someone-else','owner'));
 actor={id:'dispatch',role:'DISPATCHER'};assert.equal((await call('GET /staff-documents/:id',{},'doc1')).status,403);assert.equal((await call('POST /staff-documents')).status,403);actor={id:'owner',role:'SUPER_ADMIN'};
});
await test('Invalid staff details and duplicate usernames cannot overwrite a saved worker',async()=>{
 const before=JSON.stringify(staff[0]);
 const invalid=await call('PATCH /:id',{staffProfile:{...details,dateOfBirth:'2026-02-30'}},staff[0].id);assert.equal(invalid.status,400);assert.equal(JSON.stringify(staff[0]),before);
 const duplicate=await call('POST /',{name:'Other',email:'other@example.test',username:'OFFICE.WORKER',password:'InitialPassword123',role:'READ_ONLY',staffProfile:{}});assert.equal(duplicate.status,409);assert.equal(staff.length,1);
});
console.log(checks+' December 13 PDF checks passed. No production database, email or storage calls.');
})().catch(e=>{console.error(e);process.exitCode=1});
