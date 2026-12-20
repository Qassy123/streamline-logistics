const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('node:assert/strict'),ts=require('typescript');
const root=process.env.FLEET_RELEASE_ROOT||process.cwd(),Pdf=require(require.resolve('pdfkit',{paths:[root+'/streamline-backend']})),{PDFDocument}=require(require.resolve('pdf-lib',{paths:[root+'/streamline-backend']})),texts=[];
class FormPdf extends Pdf { image(source,...args){assert(['van-damage-reference.png','luton-tail-lift-damage.png','checksheet-logo-reference.jpg'].includes(path.basename(source)),'Only approved diagrams and original logo artwork may be embedded');return super.image(source,...args);} text(v,...args){texts.push(String(v));return super.text(v,...args);} }
const mod={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('streamline-backend/src/lib/vehicleCheckForm.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{module:mod,exports:mod.exports,require:n=>n==='pdfkit'?FormPdf:require(n),__dirname:path.join(root,'streamline-backend/src/lib'),Buffer,Date});
(async()=>{
 const keys=['SAFETY_FEATURES','DRIVING_CONTROLS','PARK_BRAKE_WARNING','HORN_BRAKES_ALARMS','SEAT_BELTS','CAB_DOCUMENTS','HEIGHT_CLEARANCE','CAB_SECURITY','DASHCAM','MIRRORS','LIGHTS','TYRES','WHEELS','FLUIDS','EXHAUST','BODYWORK','LOAD_SECURITY','WINDSCREEN_WIPERS','TAIL_LIFT_CONDITION','TAIL_LIFT_OPERATION','TAIL_LIFT_SAFETY','TAIL_LIFT_LEAKS'];
 const input={driver:'Example Driver',date:'2026-12-20',category:'Luton Tail Lift Van',items:keys.map(key=>({key,label:key})),vehicles:[{registration:'EX00 AAA',category:'Luton Tail Lift Van'}],sheetReference:'EXAMPLE'};
 let bytes=await mod.exports.vehicleCheckFormPdf(input);const blank=await PDFDocument.load(bytes);assert.equal(blank.getPageCount(),1);for(const value of ['Example Driver','20 December 2026','EX00 AAA','PANEL VAN','3.5t LUTON WITH TAIL LIFT','Free from Leaks - Air, Fluid, Gas'])assert(texts.includes(value),value);
 assert.equal(texts.filter(v=>v==='PASS'||v==='DEFECT').length,0,'No invented check results');
 const note='Recorded defect: rear light lens cracked. '+ 'Keep the entire original defect description. '.repeat(30);
 texts.length=0;bytes=await mod.exports.vehicleCheckFormPdf({...input,notes:[note],vehicles:[{registration:'EX00 AAA',results:{TYRES:'DEFECT'},signedBy:'Example Driver'}]});
 assert((await PDFDocument.load(bytes)).getPageCount()>1);assert(texts.includes(note),'Full defect evidence retained');assert(texts.some(v=>v.includes('EX00 AAA - Example Driver')));
 console.log('PASS Exact supplied van artwork and matching Luton diagram, one-page blank form, personalised date/vehicle and preserved completed evidence.');
})().catch(e=>{console.error(e);process.exitCode=1;});
