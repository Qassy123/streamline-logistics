// Isolated communication checks. No real email, provider, database or customer calls.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=process.cwd(),dep=n=>require(require.resolve(n,{paths:[root,root+'/streamline-backend']})),ts=dep('typescript'),{Prisma}=dep('@prisma/client'),D=n=>new Prisma.Decimal(n);
function loader(mocks={},extra={}){const cache=new Map();function load(rel){if(cache.has(rel))return cache.get(rel).exports;const m={exports:{}};cache.set(rel,m);vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,rel),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,{module:m,exports:m.exports,require:n=>mocks[n]||(n.startsWith('.')?load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),n))+'.ts'):dep(n)),Date,Intl,Buffer,URL,AbortSignal,console,process:{env:{RESEND_API_KEY:'test-only',FRONTEND_URL:'https://app.example.test'}},...extra});return m.exports;}return load;}
let count=0;async function test(name,fn){await fn();count++;console.log('PASS '+name);}
(async()=>{
let sdkCalls=0,sdkPayloads=[];const policy=loader({resend:{Resend:class{constructor(){this.emails={send:async payload=>{sdkCalls++;sdkPayloads.push(payload);return{data:{id:'safe-test'}};}};}}}})('streamline-backend/src/lib/email.ts');
await test('Unclassified automatic emails are blocked before any provider call; explicit and booking emails remain allowed',async()=>{
 const payload={to:'customer@example.test',subject:'Test',html:'<p>Test</p>'};assert.equal((await policy.sendEmail(payload)).disabled,true);assert.equal(sdkCalls,0);
 for(const intent of ['MANUAL','ACCOUNT_ACCESS','BOOKING_CONFIRMED','BOOKING_PAID'])await policy.sendEmail({...payload,intent});assert.equal(sdkCalls,4);
});
await test('Manual From headers include the actual staff name and keep the company sender address',async()=>{
 await policy.sendEmail({intent:'MANUAL',senderName:'Qasim Shah',department:'accounts',to:'customer@example.test',subject:'Test',html:'Test'});
 assert(sdkPayloads.at(-1).from.includes('Qasim Shah'));assert(sdkPayloads.at(-1).from.includes('<accounts@streamlinelogisticsgroup.co.uk>'));assert(!policy.manualSender('accounts','Name\n" <spoof>').includes('\n'));
});
const now=new Date(),past=new Date(+now-86400000),future=new Date(+now+86400000),base={name:'Contact',email:'contact@example.test',accountNumber:'SL-01',accountType:'BUSINESS',accountStatus:'ACTIVE',accountsEmail:null,updatedAt:now,billingProfile:null,tradeAccount:null,commercialTariffAssignment:null};
const users=[{...base,id:'b',name:'Business Contact',companyName:'Business Ltd',email:'business@example.test',billingProfile:{accountsEmail:'billing@example.test',creditLimit:D(0),paymentTermsDays:0}},
 {...base,id:'t',companyName:'Trade Ltd',email:'trade@example.test',accountType:'TRADE',tradeAccount:{status:'APPROVED'},billingProfile:{accountsEmail:null,creditLimit:D(1000),paymentTermsDays:14}},
 {...base,id:'c',companyName:'Commercial Ltd',email:'commercial@example.test',commercialTariffAssignment:{tariff:{name:'Gold'}}},
 {...base,id:'p',companyName:null,accountType:'PRIVATE'}];
const invoice=(id,userId,total,status='ISSUED')=>({id,userId,invoiceNumber:'INV-'+id,status,total:D(total),allocations:[],creditNotes:[],commercialMembers:[],commercialGroupId:null,commercialPeriod:null,dueDate:past,updatedAt:now,createdAt:past,paymentTerms:'Due on the recorded invoice date',archivedCustomerId:null});
const ib=invoice('b1','b',120);ib.allocations=[{amount:D(20)}];ib.creditNotes=[{amount:D(10),status:'ISSUED'}];
const it=invoice('t1','t',240,'PAID');it.allocations=[{amount:D(240)}];
const ic=invoice('c1','c',500);ic.commercialPeriod='2026-12-20';ic.commercialMembers=[{...invoice('member1','c',200),allocations:[{amount:D(50)}]},{...invoice('member2','c',300,'PAID')}];
const pending=invoice('draft','b',99,'DRAFT'),invoices=[ib,it,ic,pending];
const bookings=[{id:'booking-b',userId:'b',reference:'SL-B',status:'CONFIRMED',collectionDate:future,collectionWindow:'08:00-10:00',collectionAddress:'Business collection',deliveryAddress:'Business delivery',totalPrice:D(120),updatedAt:now,commercialAllocation:null,commercialContractShift:null,pod:null,driverStops:[]}];
const quotes=[{id:'quote-b',userId:'b',status:'Draft',totalPrice:D(120),collectionDate:future,collectionWindow:'08:00-10:00',collectionAddress:'Business collection',deliveryAddress:'Business delivery',updatedAt:now}];
let actor={id:'admin',name:'Qasim Shah',role:'SUPER_ADMIN'},providerMode='ok',providerCalls=[],pdfCalls=0;const outbox=new Map(),logs=new Map(),enquiries=[];
const filterInvoices=where=>invoices.filter(i=>(!where.userId||i.userId===where.userId)&&(!where.id||i.id===where.id)&&(!where.status?.notIn||!where.status.notIn.includes(i.status)));
const db={user:{findFirst:async({where})=>users.find(u=>u.id===where.id&&u.accountType!=='PRIVATE')||null,findMany:async({where})=>users.filter(u=>!where?.OR||where.OR.some(w=>w.accountType? w.accountType.in.includes(u.accountType):!!u.commercialTariffAssignment))},
 invoice:{findFirst:async({where})=>filterInvoices(where)[0]||null,findMany:async({where})=>filterInvoices(where)},
 booking:{findFirst:async({where})=>bookings.find(b=>b.userId===where.userId&&b.id===where.id)||null,findMany:async({where})=>bookings.filter(b=>b.userId===where.userId)},
 quote:{findFirst:async({where})=>quotes.find(q=>q.userId===where.userId&&q.id===where.id)||null,findMany:async({where})=>quotes.filter(q=>q.userId===where.userId)},
 customerEmailMessage:{findUnique:async({where})=>outbox.get(where.id)||null,create:async({data})=>{const row={status:"SENDING",createdAt:new Date(),updatedAt:new Date(),...data};outbox.set(row.id,row);return row;},update:async({where,data})=>{const row=outbox.get(where.id);Object.assign(row,data,{updatedAt:new Date()});return row;},findMany:async({where})=>[...outbox.values()].filter(r=>r.customerId===where.customerId&&(!where.templateKey||where.templateKey.in.includes(r.templateKey)))},
 emailLog:{upsert:async({where,create})=>{if(!logs.has(where.id))logs.set(where.id,create);return logs.get(where.id);}},
 contactEnquiry:{create:async({data})=>{enquiries.push(data);return data;},findMany:async()=>enquiries,count:async()=>enquiries.length},$executeRaw:async()=>0};
let lock=Promise.resolve();db.$transaction=fn=>{const work=lock.then(()=>fn(db));lock=work.catch(()=>{});return work;};
const routes=new Map(),router={get:(p,h)=>routes.set('GET '+p,h),post:(p,h)=>routes.set('POST '+p,h)};
const load=loader({express:{Router:()=>router},'../lib/prisma':{prisma:db},'../lib/centralAdmin':{centralAdminAccess:()=>({authorised:!!actor,admin:actor,status:actor?200:401,error:'Sign in'})},'./invoices':{invoiceInclude:()=>({})},'../lib/invoicePdf':{getStoredInvoicePdfBuffer:async i=>{pdfCalls++;return Buffer.from('PDF '+i.invoiceNumber);},renderCommercialAllocationInvoicePdf:async i=>{pdfCalls++;return Buffer.from('PDF '+i.invoiceNumber);}},'../lib/email':{departmentSender:d=>d+'@streamlinelogisticsgroup.co.uk',manualSender:policy.manualSender,emailLayout:policy.emailLayout,sendEmail:async payload=>{providerCalls.push(payload);if(providerMode==='throw')throw Error('network');if(providerMode==='fail')return {data:null,error:{message:'rejected'}};return{data:{id:'provider-'+providerCalls.length},error:null};}}});
const hub=load('streamline-backend/src/routes/adminEmails.ts'),templates=load('streamline-backend/src/lib/customerEmailTemplates.ts');
async function call(key,body={},params={},query={}){let status=200,result;const res={setHeader(){},status(v){status=v;return res;},json(v){result=v;return res;}};await routes.get(key)({method:key.split(' ')[0],body,params,query},res);return{status,body:result};}
const preview=body=>call('POST /preview',body);
await test('All three account categories are detected without changing customer types; Private accounts are excluded',async()=>{
 const r=await call('GET /');assert.equal(r.status,200);assert.equal(r.body.customers.length,3);assert.equal(r.body.customers.find(c=>c.id==='c').category,'COMMERCIAL');assert.equal(users[2].accountType,'BUSINESS');assert.equal((await preview({customerId:'p',templateKey:'custom'})).status,404);assert(r.body.templates.length>=25);
});
await test('Partial payments, issued credits and consolidated members produce the true outstanding balance',()=>{
 assert.equal(hub.emailInvoiceBalance(ib).toString(),'90');assert.equal(hub.emailInvoiceBalance(it).toString(),'0');assert.equal(hub.emailInvoiceBalance(ic).toString(),'150');
});
await test('Customer context supplies invoice numbers and actual balances, including paid and pending states',async()=>{
 const r=await call('GET /customers/:id',{}, {id:'b'});assert.equal(r.body.invoices.find(i=>i.id==='b1').balance,'90');assert.equal(r.body.invoices.find(i=>i.id==='b1').invoiceNumber,'INV-b1');assert.equal(r.body.invoices.find(i=>i.id==='draft').status,'DRAFT');
});
await test('Invoice reminders personalise the recipient, account name, invoice number, amount and existing terms',async()=>{
 const r=await preview({customerId:'b',templateKey:'invoice_reminder',invoiceId:'b1'});assert.equal(r.status,200);assert.equal(r.body.recipient,'billing@example.test');assert.equal(r.body.senderName,'Qasim Shah');assert(r.body.from.includes('Qasim Shah'));assert(r.body.body.includes('Business Ltd'));assert(r.body.body.includes('INV-b1'));assert(r.body.body.includes('£90.00'));assert(r.body.body.includes(ib.paymentTerms));assert.equal(providerCalls.length,0);
});
await test('Statements list all outstanding invoice numbers and balances with a correctly rounded total',async()=>{
 const second=invoice('b2','b',25.55);invoices.push(second);const r=await preview({customerId:'b',templateKey:'statement'});assert.equal(r.status,200);assert(r.body.body.includes('INV-b1'));assert(r.body.body.includes('INV-b2'));assert(r.body.body.includes('£115.55'));assert(!r.body.body.includes('INV-draft'));invoices.pop();
});
await test('Business, Trade and Commercial welcome templates are different and use their own account details',async()=>{
 for(const id of ['b','t','c']){const r=await preview({customerId:id,templateKey:'welcome'});assert.equal(r.status,200);assert(r.body.body.includes(users.find(u=>u.id===id).companyName));assert(r.body.body.includes(id==='t'?'15th':id==='c'?'Commercial':'Business'));}
});
await test('Wrong-customer invoices, bookings and quotes are rejected before a message or PDF can be sent',async()=>{
 for(const input of [{templateKey:'invoice',invoiceId:'c1'},{templateKey:'booking_confirmation',bookingId:'other'},{templateKey:'quote',quoteId:'other'}])assert.equal((await preview({customerId:'b',...input})).status,400);
 assert.equal(pdfCalls,0);assert.equal(providerCalls.length,0);
});
await test('Pending invoices and paid-invoice reminders are blocked; payment receipts require a recorded paid invoice',async()=>{
 assert.equal((await preview({customerId:'b',templateKey:'invoice',invoiceId:'draft'})).status,400);
 assert.equal((await preview({customerId:'t',templateKey:'invoice_reminder',invoiceId:'t1'})).status,400);
 assert.equal((await preview({customerId:'b',templateKey:'payment_received',invoiceId:'b1'})).status,400);
 assert.equal((await preview({customerId:'t',templateKey:'payment_received',invoiceId:'t1'})).status,200);
});
await test('Finance emails are restricted by role; read-only accounts and unsigned requests cannot send',async()=>{
 actor={id:'dispatch',name:'Dispatcher',role:'DISPATCHER'};assert.equal((await preview({customerId:'b',templateKey:'invoice',invoiceId:'b1'})).status,403);assert.equal((await call('GET /customers/:id',{}, {id:'b'})).body.invoices.length,0);assert.equal((await preview({customerId:'b',templateKey:'custom'})).status,200);
 actor={id:'read',name:'Reader',role:'READ_ONLY'};assert.equal((await preview({customerId:'b',templateKey:'custom'})).status,403);actor=null;assert.equal((await call('GET /')).status,401);actor={id:'admin',name:'Qasim Shah',role:'SUPER_ADMIN'};
});
let request;
await test('A click sends the edited email with its invoice PDF; replaying that request cannot send twice or change finances',async()=>{
 const prepared=await preview({customerId:'b',templateKey:'invoice_reminder',invoiceId:'b1'});
 request={customerId:'b',templateKey:'invoice_reminder',invoiceId:'b1',contextRevision:prepared.body.contextRevision,requestId:crypto.randomUUID(),subject:'Edited reminder',body:prepared.body.body+'\n\n<script>not HTML</script>'};
 const before=ib.total.toString();assert.equal((await call('POST /send',{...request,senderName:'Fake Sender',recipient:'wrong@example.test'})).status,200);assert.equal(providerCalls[0].to,'billing@example.test');assert.equal(providerCalls.length,1);assert.equal(providerCalls[0].intent,'MANUAL');assert.equal(providerCalls[0].senderName,'Qasim Shah');assert(providerCalls[0].html.includes('/email-logo.png'));assert(providerCalls[0].html.includes('Sent by <strong>Qasim Shah</strong>'));assert.equal(outbox.get(request.requestId).senderName,'Qasim Shah');assert(providerCalls[0].html.includes('&lt;script&gt;'));assert.equal(providerCalls[0].attachments[0].filename,'invoice-INV-b1.pdf');assert.equal(ib.total.toString(),before);assert.equal(ib.status,'ISSUED');assert.equal(outbox.get(request.requestId).status,'SENT');
 assert.equal((await call('POST /send',request)).body.alreadySent,true);assert.equal(providerCalls.length,1);assert.equal(logs.size,1);
 assert.equal((await call('POST /send',{...request,subject:'Changed'})).status,409);
});
await test('Saved send attempts can be recovered with their original content and id, without exposing finance emails to dispatch',async()=>{
 const saved=await call('GET /messages/:id',{}, {id:request.requestId});assert.equal(saved.status,200);assert.equal(saved.body.requestId,request.requestId);assert.equal(saved.body.draft.body,request.body);assert.equal(saved.body.invoiceId,'b1');
 actor={id:'dispatch',name:'Dispatcher',role:'DISPATCHER'};assert.equal((await call('GET /messages/:id',{}, {id:request.requestId})).status,403);actor={id:'admin',name:'Qasim Shah',role:'SUPER_ADMIN'};
});
await test('Changing the balance after preview blocks a stale reminder before provider delivery',async()=>{
 const r=await preview({customerId:'b',templateKey:'invoice_reminder',invoiceId:'b1'}),before=providerCalls.length;ib.allocations.push({amount:D(5)});
 assert.equal((await call('POST /send',{customerId:'b',templateKey:'invoice_reminder',invoiceId:'b1',contextRevision:r.body.contextRevision,requestId:crypto.randomUUID(),subject:r.body.subject,body:r.body.body})).status,409);assert.equal(providerCalls.length,before);ib.allocations.pop();
});
await test('Provider failures remain failed, while uncertain delivery retries reuse the same provider idempotency key',async()=>{
 const r=await preview({customerId:'c',templateKey:'custom'}),input={customerId:'c',templateKey:'custom',contextRevision:r.body.contextRevision,requestId:crypto.randomUUID(),subject:'Custom update',body:'A custom message for this Commercial account.'};
 providerMode='fail';assert.equal((await call('POST /send',input)).status,502);assert.equal(outbox.get(input.requestId).status,'FAILED');
 providerMode='throw';assert.equal((await call('POST /send',input)).status,502);assert.equal(outbox.get(input.requestId).status,'UNKNOWN');const key=providerCalls.at(-1).idempotencyKey;
 providerMode='ok';assert.equal((await call('POST /send',input)).status,200);assert.equal(providerCalls.at(-1).idempotencyKey,key);assert.equal(outbox.get(input.requestId).status,'SENT');
});
await test('Concurrent clicks share one provider delivery and one sent log',async()=>{
 const r=await preview({customerId:'c',templateKey:'custom'}),input={customerId:'c',templateKey:'custom',contextRevision:r.body.contextRevision,requestId:crypto.randomUUID(),subject:'One delivery',body:'A single reviewed message.'},before=providerCalls.length;
 const results=await Promise.all([call('POST /send',input),call('POST /send',input)]);assert(results.some(r=>r.status===200));assert(results.every(r=>r.status===200||r.status===409));assert.equal(providerCalls.length,before+1);assert.equal(outbox.get(input.requestId).status,'SENT');
});
await test('Automatic customer creation does not generate or email password setup links',async()=>{
 const invite=loader({'./prisma':{prisma:{user:{findUnique(){throw Error('Unexpected automatic invitation lookup');}}}},'./email':{sendEmail(){throw Error('Unexpected automatic email');}}})('streamline-backend/src/lib/customerPasswordInvite.ts');
 const result=await invite.sendCustomerPasswordInvite('account');assert.equal(result.sent,false);assert.equal(result.manualRequired,true);
});
await test('Expired ambiguous attempts cannot be blindly resent after the provider deduplication window',async()=>{
 const r=await preview({customerId:'c',templateKey:'custom'}),input={customerId:'c',templateKey:'custom',contextRevision:r.body.contextRevision,requestId:crypto.randomUUID(),subject:'Old attempt',body:'An account update.'};
 providerMode='throw';await call('POST /send',input);providerMode='ok';outbox.get(input.requestId).createdAt=new Date(Date.now()-24*3600000);const before=providerCalls.length;assert.equal((await call('POST /send',input)).status,409);assert.equal(providerCalls.length,before);
});
await test('The automatic invoice reminder entry point performs no customer query or provider delivery',async()=>{
 const source=fs.readFileSync('streamline-backend/src/routes/invoices.ts','utf8'),ast=ts.createSourceFile('invoices.ts',source,ts.ScriptTarget.Latest,true),fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='runInvoiceReminders');
 const code=ts.transpileModule(fn.getText(ast),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,m={exports:{}};
 vm.runInNewContext(code,{exports:m.exports,prisma:new Proxy({}, {get(){throw Error('Unexpected automatic query');}})});const r=await m.exports.runInvoiceReminders();assert.equal(r.disabled,true);assert.equal(r.sent,0);
});
await test('Trade account decisions still send automatically and retain their existing retry/idempotency behaviour',async()=>{
 const mail={id:'decision',decision:'APPROVED',recipient:'trade@example.test',companyName:'Trade Ltd',sentAt:null};let calls=0;
 const trade=loader({'./prisma':{prisma:{tradeDecisionEmail:{findMany:async()=>[mail],findUnique:async()=>mail,update:async({data})=>Object.assign(mail,data)}}},'./email':{departmentEmail:d=>d+'@example.test',departmentSender:d=>d+'@example.test',emailLayout:(_title,html)=>html}},{fetch:async(_url,args)=>{calls++;assert.equal(args.headers['Idempotency-Key'],'trade-decision-decision');return{ok:true,json:async()=>({id:'trade-sent'})};}})('streamline-backend/src/lib/tradeDecisionEmail.ts');
 await trade.processTradeDecisionEmails();assert.equal(calls,1);assert(mail.sentAt);await trade.sendTradeDecisionEmail('decision');assert.equal(calls,1);
});
await test('Website enquiries are saved and visible without automatic emails or lost contact details',async()=>{
 load('streamline-backend/src/routes/contact.ts');const before=providerCalls.length;assert.equal((await call('POST /',{name:'Enquirer',email:'enquirer@example.test',message:'Please quote for a delivery.'})).status,200);assert.equal(enquiries.length,1);assert.equal(providerCalls.length,before);
 const r=await call('GET /enquiries');assert.equal(r.body.total,1);assert.equal(r.body.enquiries[0].email,'enquirer@example.test');
});
console.log(count+' manual email checks passed. All providers and persistence were mocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
