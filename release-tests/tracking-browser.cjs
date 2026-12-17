const root=process.env.FLEET_RELEASE_ROOT||process.cwd(),fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),ts=require(require.resolve('typescript',{paths:[root]}));
const react=require(root+'/node_modules/react'),render=require(root+'/node_modules/react-dom/server').renderToStaticMarkup;
const source=fs.readFileSync(root+'/components/driver/DriverTrackerStatus.tsx','utf8');
async function check({online=true,visibility='visible',reject=false}={}){
 const effects=[],timers=new Map(),calls=[],messages=[],cleanups=[];
 const hooks={...react,useState:()=>[null,value=>messages.push(value)],useEffect:f=>effects.push(f)};
 const request=async(path,options)=>{calls.push({path,options});if(reject)throw Error('network');return{trackingLive:false,hardwareTrackerConnected:true,lastLocationAt:null,locationState:'WAITING'};};
 const module={exports:{}};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText,{module,exports:module.exports,require:n=>n==='react'?hooks:n==='./DriverPortalShell'?{useDriverPortal:()=>({request,online})}:require(require.resolve(n,{paths:[root]})),navigator:{onLine:online,get geolocation(){throw Error('No phone location access is allowed');}},document:{visibilityState:visibility},window:{setInterval:f=>{timers.set(1,f);return 1;},clearInterval:id=>timers.delete(id)},Date,console});
 const html=render(module.exports.default({bookingId:'assigned-job'}));
 effects.forEach(f=>cleanups.push(f()));for(let i=0;i<8;i++)await Promise.resolve();
 assert(html.includes('Vehicle tracking'));assert(!html.includes('Share phone location'));
 if(online&&visibility==='visible'){assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/driver/tracking/assigned-job');assert.equal(calls[0].options,undefined);}else assert.equal(calls.length,0);
 cleanups.forEach(f=>f?.());assert.equal(timers.size,0);
 return messages;
}
(async()=>{await check();await check({online:false});await check({visibility:'hidden'});const messages=await check({reject:true});assert(messages.some(x=>typeof x==='string'&&x.includes('unavailable')));console.log('PASS Driver tracker status polls read-only status, never requests phone GPS, handles offline/errors, and cleans up timers.');})().catch(e=>{console.error(e);process.exitCode=1;});
