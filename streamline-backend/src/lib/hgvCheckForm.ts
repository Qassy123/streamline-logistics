import PDFDocument from "pdfkit";
import { PDFDocument as Pdf, pushGraphicsState, popGraphicsState, rectangle, clip, endPath } from "pdf-lib";
import fs from "fs";
import path from "path";
import { prisma } from "./prisma";
import type { VehicleCheckForm } from "./vehicleCheckForm";

export type HgvCheckKind = "rigid" | "class1";
export function hgvCheckKind(category: string): HgvCheckKind | null {
  if (/class\s*1|c\s*[+&]\s*e|artic/i.test(category)) return "class1";
  return /7[.,]5|class\s*2|rigid|\(c\)/i.test(category) ? "rigid" : null;
}
export const hgvCheckTitles = { rigid: "Rigid 7.5T & Class 2 (C)", class1: "Heavy goods vehicle Class 1 (C&E)" };

const shared = {
  controls: "Driving Controls Condition - Wear & Operation",
  horn: "Horn, Brakes, Reverse Alarm & Instrument Warning Devices - Correct Operation",
  belts: "Seat Belts Undamaged & Operate Correctly (Test Seat Belt Off Warning Device) - BELTS MUST BE WORN",
  docs: "Signs & Documentation Displayed (Plating Certificate, FORS Certificate, Cameras (cab & rear)\nBlind Spot Take Care, Height Indicator, No Smoking)",
  loose: "Loose Items - Stowed Securely in Cab",
  tacho: "Tachograph - Works Correctly, 3x Spare Digital Print Rolls Available",
  licence: "O Licence Disc - Displayed, In Date and Secure",
  exhaust: "Exhaust - Visual Check for Condition & Excessive Smoke Emissions",
  suspension: "Air Suspension - Correct Operation - Set to Normal Ride Height",
  height: "Vehicle Height Indicator adjusted to correct height",
  bump: "Accident Bump Cards MUST be carried at all times. Are these available in the cab? Y/N",
  mirrors: "Mirrors - Secure, Undamaged & Correctly Aligned",
  abs: "Brakes - ABS/EBS Sequence Correct",
  brakes: "Brakes - Correct Air Pressure, Correct Operation, Free from Leaks",
  fuel: "All Fuel & AdBlue Tanks Secure, Caps In Place & Free from Leaks",
  lights: "All Lights, Indicators & Stop Lights - Working, Clean & Undamaged",
  reflectors: "Reflectors & Markings - Free from Damage & Clearly Visible",
  plates: "Number Plates - Secure, Legible & Undamaged",
  tyres: "Tyres - Visual Check for Inflation, Tread Wear, Damage - Sidewall Cuts & or Bulges",
  wheels: "Wheels & Wheel Nuts - Visual Check for Condition & Security - Yellow Wheel Nut Indicators Fitted to\nEvery Nut / No Movement Evident (2 x Red Indicators carried per Aluminium wheel)",
  spray: "Spray Suppression - Wings & Flaps - Fitted & Undamaged",
  body: "Vehicle Bodywork (inc cab) Steps, Handles, Curtains, Doors, Locks, Sideguards, Underruns, Straps &\nRemovable Advertising - Safe, secure, free from damage and roadworthy",
  windscreen: "Windscreen Undamaged - Wipers & Washers Working Correctly",
  obstruction: "Free from obstructions in the swept area of windscreen or on the dashboard area, e.g. Sat Nav, phones etc. Y/N",
  fluids: "Fluid Levels - Sufficient Engine & Hydraulic Equipment Oil, Coolant, Fuel, Screen Wash, AdBlue",
  load: "Load Secured Adequately",
};
const safety = "Do you understand how the safety features operate if fitted to this vehicle e.g. Park Brake Warning? Y/N\nIf No - Do not use until shown by Transport Management. Confirm Yes when shown and understood.";
const generalRigid = [safety, shared.controls,
  '"Park Brake Off / Door Open" Warning Device - Is it Fitted & Operational?\nTest with Care: Apply foot brake always Re-apply Hand Brake once completed.',
  shared.horn, shared.belts, shared.docs, shared.loose, shared.tacho, shared.licence, shared.exhaust, shared.suspension, shared.height, shared.bump,
  "Is the vehicle fitted with a forward facing camera? If so does it power up? Is it fitted securely?\nDoes the activation button work (press & test)?", shared.mirrors, shared.abs, shared.brakes, shared.fuel, shared.lights,
  "Confirm Operation of N/S/F Proximity Warning Sensors during shift\n(Warning Lamp & Audible) (Where fitted)",
  "Confirm Operation of Rear Proximity Warning Sensors during shift\n(Warning Lamps) (Where fitted)",
  shared.reflectors, shared.plates, shared.tyres, shared.wheels, shared.spray, shared.body, shared.windscreen, shared.obstruction, shared.fluids, shared.load];
const generalClass1 = [safety, shared.controls,
  '"Park Brake Off / Door Open" Warning Device - Is it Fitted & Operational? Test With Care: Apply foot\nbrake, always re-apply Hand Brake Before Exiting Cab.',
  shared.horn, shared.belts, shared.docs, shared.loose, shared.tacho, shared.licence, shared.exhaust, shared.suspension, shared.height, shared.bump,
  "Is the vehicle fitted with a Forward Facing Camera? If so does it power up? Is it fitted securely?", shared.mirrors, shared.abs, shared.brakes,
  "Vehicle to Trailer Air, Electrical & ABS Lines & Connections - Secure & Undamaged",
  "Trailer Coupling - Secure, Safety Locking Devices Connected (Clips/levers) TUG TEST CARRIED OUT Y/N",
  "Confirm Operation of N/S/F Proximity Warning Sensors during shift (Warning Lamp & Audible) (Where\nFitted)",
  "Confirm Operation of Rear Proximity Warning Sensors during shift (Warning Lamps) (Where Fitted)", shared.fuel,
  "Trailer Landing Legs - Undamaged, Secure, Handle Correctly Stowed", shared.lights, shared.reflectors, shared.plates,
  "Trailer MOT Disc Displayed & In Date. Plating Certificate Fitted and Secure", shared.tyres, shared.wheels,
  "Trailers Fitted with 17.5 & 19.5 inch Wheels. Wheel Nut, Wire Figure of 8 Clips Fitted to All Nuts and\nSecure - These Clips Replace Yellow Indicators",
  "Where fitted ensure correct operation of Ground Coupling System, Stowage, Air Leaks and warning\nlight operation.", shared.spray, shared.body, shared.load, shared.obstruction, shared.windscreen, shared.fluids];
const ancillaryRigid = ["Secure & Undamaged", "Operated correctly", "Safety Devices, Locking Mechanisms, Legs/Stands - In Place, Secure & Operate Correctly", "Free from Leaks - Air, Fluid, Gas"];
const ancillaryClass1 = ["Secure & Undamaged", "Operates correctly", "Warning Lights & Devices Operate Correctly, Signs in Place", "Safety Devices, Locking Mechanisms, Legs/Stands - In Place, Secure & Operate Correctly", "Free from Leaks - Air, Fluid, Gas", "Power Supplies - Condition of Leads & Sockets", "Slam Lock System", "Twisthouse Locks", "Twisthouse Housing", "Tail Lift Switch's Internal - Secure & working", "Tail Lift Switch's External - Secure & working", "Tail Lift Footplate - Secure & working"];
const rigidEdges = [271,340,375,443,478,513,581,615,649,683,718,753,788,822,890,925,960,994,1028,1061,1131,1200,1234,1268,1302,1372,1406,1474,1508,1543,1577,1612];
const class1Edges = [221,261,285,328,351,373,420,443,466,490,513,535,558,582,605,628,651,675,697,720,763,786,810,833,856,879,902,924,948,991,1034,1077,1099,1142,1166,1189,1212,1235];
const excludedTrailers = new Set([1,2,3,4,6,7,8,9,10,12,13,14,19,34,35,36]);
const excludedVehicles = new Set([20,26,29,30]);

export async function hgvCheckFormPdf(input: VehicleCheckForm, kind: HgvCheckKind = hgvCheckKind(input.category) || "rigid") {
  let transportContact = "07301827224";
  try {
    const company = await prisma.companySettings.findFirst({ orderBy: { createdAt: "asc" }, select: { telephone: true } });
    transportContact = company?.telephone?.trim() || transportContact;
  } catch { /* Use the established Streamline number if company settings are temporarily unavailable. */ }
  const rigid = kind === "rigid", base = rigid ? 1400 : 1200, scale = 597.6 / base, height = 841.28155, navy = "#071d49", pale = "#d9eafa";
  const title = hgvCheckTitles[kind], date = input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? new Date(input.date + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : input.date || "";
  const placements: { crop: number[]; target: number[] }[] = [];
  const buffer = await new Promise<Buffer>((resolve,reject) => {
    const doc = new PDFDocument({size:[597.6,height],margin:0,info:{Title:title,Author:"Streamline Logistics Group"}}), chunks:Buffer[]=[];
    doc.on("data",b=>chunks.push(b));doc.on("error",reject);doc.on("end",()=>resolve(Buffer.concat(chunks)));
    const text=(v:string,x:number,y:number,w:number,size=rigid?18:13.5,bold=false,color="#111111",align:"left"|"center"="left")=>doc.font(bold?"Helvetica-Bold":"Helvetica").fontSize(size).fillColor(color).text(v,x,y,{width:w,height:base,lineGap:0,align});
    const box=(x:number,y:number,w:number,h:number,fill="white")=>doc.lineWidth(rigid?1.1:0.85).rect(x,y,w,h).fillAndStroke(fill,"#333333");
    const line=(x:number,y:number,xx:number,yy:number)=>doc.strokeColor("#333333").lineWidth(rigid?1.1:0.85).moveTo(x,y).lineTo(xx,yy).stroke();
    const logo=(x:number,y:number,w:number)=>{const s=w/243;doc.save().rect(x,y,w,58*s).clip().image(path.resolve(__dirname,"../../assets/checksheet-logo-reference.jpg"),x-617*s,y-26*s,{width:896*s}).restore();};
    const band=(v:string,x:number,y:number,w:number,h:number,size=rigid?21:16)=>{box(x,y,w,h,navy);text(v,x+4,y+4,w-8,size,true,"white");};
    const warning="In the event any accident or incident is recorded, please retain a copy as part of\nthe accident investigation pack.";
    const footer=()=>{
      const yy=rigid?1930:1645;
      text("Streamline Logistics Group | "+title+" | FOR UK USE ONLY",24,yy,base-450,rigid?12:10.5);
      if(input.sheetReference)text("Sheet reference: "+input.sheetReference,24,yy+16,base-450,rigid?12:10.5);
      text("streamlinelogisticsgroup.co.uk\nTransport contact: "+transportContact,base-380,yy,356,rigid?12:10.5);
    };
    doc.save().scale(scale);
    band(title,rigid?26:24,4,rigid?864:720,rigid?47:32,rigid?29:23);
    logo(rigid?1180:1010,rigid?19:14,rigid?185:162);
    text(warning,rigid?220:190,rigid?56:37,rigid?940:810,rigid?22:19,true,"#111111","center");
    const x=rigid?26:24,right=rigid?1364:1168,nameEnd=rigid?962:825,dateEnd=rigid?1065:913,dy=rigid?110:85,dh=rigid?56:54;
    band("Driver Name",x,dy,rigid?202:173,dh,rigid?23:20);box(rigid?228:197,dy,nameEnd-(rigid?228:197),dh);text(input.driver,rigid?237:205,dy+15,nameEnd-(rigid?245:212),rigid?23:19);
    band("Date",nameEnd,dy,dateEnd-nameEnd,dh,rigid?23:20);box(dateEnd,dy,right-dateEnd,dh);text(date,dateEnd+6,dy+15,right-dateEnd-12,rigid?21:17);
    const labelEnd=rigid?937:711,columns=rigid?2:8,cw=(right-labelEnd)/columns,legendY=rigid?166:139,legendH=rigid?70:57;
    box(x,legendY,labelEnd-x,legendH);
    text("ITEMS TO BE\nCHECKED ON\nEVERY SHIFT",x+4,legendY+8,rigid?140:130,rigid?15:13,true);
    text("TICK [  ] = Satisfactory\nCROSS [  ] = Action Required",rigid?170:165,legendY+9,rigid?235:225,rigid?16:13.5,true);
    text("Y/N = Yes or No\nN/A = Not Applicable to this Vehicle/Trailer",rigid?416:395,legendY+9,labelEnd-(rigid?422:402),rigid?16:13.5,true);
    for(let i=0;i<columns;i++){const cx=labelEnd+i*cw;band(i<2?"Vehicle "+(i+1):"Trailer "+(i-1),cx,legendY,cw,rigid?27:21,rigid?17:11.5);box(cx,legendY+(rigid?27:21),cw,legendH-(rigid?27:21));if(i<2)text(input.vehicles[i]?.registration||"",cx+4,legendY+(rigid?35:27),cw-8,rigid?21:12);}
    const top=rigid?236:196;band("General Items",x,top,right-x,rigid?35:25);
    const rows=rigid?generalRigid:generalClass1,edges=rigid?rigidEdges:class1Edges;
    rows.forEach((v,i)=>{const y=edges[i],h=edges[i+1]-y;box(x,y,labelEnd-x,h);text(v,x+4,y+5,labelEnd-x-8);for(let j=0;j<columns;j++)box(labelEnd+j*cw,y,cw,h,!rigid&&(j>=2?excludedTrailers.has(i):excludedVehicles.has(i))?"#d8d8d8":"white");});
    const ay=rigid?1612:1235,ah=rigid?35:24;band(rigid?"Ancillary/Specialist Equipment Section (Tail Lifts)":"Ancillary/Specialist Equipment Section (Refrigeration, Tail Lifts, Cranes, Truck Mounted FLT, Moving Floors, Demounts, Skeletals)",x,ay,right-x,ah,rigid?20:13.3);
    const ancillary=rigid?ancillaryRigid:ancillaryClass1,ae=rigid?[1647,1680,1715,1749,1784]:[1259,1281,1303,1327,1349,1372,1395,1419,1442,1464,1488,1511,1536];
    ancillary.forEach((v,i)=>{box(x,ae[i],labelEnd-x,ae[i+1]-ae[i]);text(v,x+4,ae[i]+5,labelEnd-x-8);for(let j=0;j<columns;j++)box(labelEnd+j*cw,ae[i],cw,ae[i+1]-ae[i]);});
    const fy=rigid?1784:1536;band("Defect Report Summary",x,fy,right-x,rigid?35:22);
    box(x,rigid?1819:1558,labelEnd-x,rigid?34:22,pale);text("Defect Book Reference Number",x+4,rigid?1826:1562,labelEnd-x-8,rigid?19:13.5,true);
    for(let j=0;j<columns;j++){box(labelEnd+j*cw,rigid?1819:1558,cw,rigid?34:22);if(j===0)text(input.defectReference||"",labelEnd+4,rigid?1826:1562,cw-8,rigid?17:11);}
    const declaration="I have followed the company equipment check and Defect Reporting procedures in accordance with\ninstructions and I confirm that all items have been properly checked and defects reported.";
    box(x,rigid?1853:1580,labelEnd-x,rigid?67:57,pale);text(declaration,x+4,rigid?1865:1590,labelEnd-x-8,rigid?18:13.5,true);
    for(let j=0;j<columns;j++){box(labelEnd+j*cw,rigid?1853:1580,cw,rigid?67:57);text("Signed",labelEnd+j*cw+4,rigid?1860:1587,cw-8,rigid?11:10,true);}
    footer();doc.restore();doc.addPage();doc.save().scale(scale);
    logo(rigid?1176:1008,rigid?11:13,rigid?190:166);text(warning,rigid?220:180,rigid?26:26,rigid?940:805,rigid?22:19,true,"#111111","center");
    band("NEW DAMAGE ACCIDENT REPORT\nTo be completed in the event of any New Damage",x,rigid?81:75,right-x,rigid?89:75,rigid?28:25);
    const vehicleHead=rigid?170:150,vehicleHeadH=rigid?32:29,mid=rigid?694:593;
    for(let i=0;i<2;i++){const xx=i?mid:x,w=i?right-mid:mid-x;box(xx,vehicleHead,w,vehicleHeadH,pale);text(rigid?"Vehicle "+(i+1):"Vehicle / Trailer "+(i+1),xx,vehicleHead+6,w,rigid?19:16,true,"#111111","center");}
    if(rigid){
      box(x,202,right-x,485);line(mid,202,mid,687);placements.push({crop:[30,204,1332,481],target:[30,204,1332,481]});
      band("Use Schematic Drawings Above to Show Damage to Rigids Used During Your Day",x,687,right-x,69,22);
    }else{
      box(x,179,right-x,216);line(mid,179,mid,395);placements.push({crop:[23,180,1142,213],target:[23,180,1142,213]});
      band("Use Schematic Drawings Above to Show Damage to Artics or Rigids and Drawings Below\nfor Drawbar Trailers, Additional Trailers or Demount Boxes Used During Your Day",x,395,right-x,59,19);
      for(let i=0;i<3;i++){const xx=x+i*(right-x)/3;box(xx,454,(right-x)/3,30,pale);text("Demount Box / Drawbar / Trailer",xx,461,(right-x)/3,15,true,"#111111","center");box(xx,484,(right-x)/3,343);for(const yy of [490,657]){box(xx+106,yy,172,26);text("Trailer No:",xx+110,yy+6,164,12,true);}}
      placements.push({crop:[24,520,1140,128],target:[24,520,1140,128]},{crop:[24,685,1140,128],target:[24,685,1140,128]});
    }
    const notesTop=rigid?756:827,notesBottom=rigid?1308:1009,notesSplit=rigid?471:402,secondY=rigid?1035:918;
    box(x,notesTop,notesSplit-x,notesBottom-notesTop);text("Additional Information",x,notesTop+7,notesSplit-x,rigid?18:15,true,"#111111","center");
    box(notesSplit,notesTop,right-notesSplit,secondY-notesTop);text("Location & Time Damage Occurred",notesSplit,notesTop+7,right-notesSplit,rigid?18:15,true,"#111111","center");
    box(notesSplit,secondY,right-notesSplit,notesBottom-secondY);text("How Damage Was Caused",notesSplit,secondY+7,right-notesSplit,rigid?18:15,true,"#111111","center");
    const defectH=rigid?66:56,defectW=rigid?200:173;box(x,notesBottom,defectW,defectH,pale);text("Defect Note\nNumber",x+4,notesBottom+12,defectW-8,rigid?21:16,true,"#111111","center");box(x+defectW,notesBottom,right-x-defectW,defectH);
    const hy=rigid?1374:1065,split=rigid?677:594,conversion=rigid?912:780;
    band("DRIVER TO CHECK VEHICLE HEIGHT BEFORE LEAVING SITE",x,hy,split-x,rigid?35:28,rigid?16:13);
    const hlabel="THIS VEHICLE'S HEIGHT WHEN LEAVING SITE IS";
    const heightFields=(xx:number,yy:number,w:number,h:number)=>{box(xx,yy,w,rigid?32:29,pale);text(hlabel,xx+3,yy+7,w-6,rigid?15:9.5,true);const rowY=yy+(rigid?32:29),rowH=(h-(rigid?32:29))/2;for(let r=0;r<2;r++)for(let c=0;c<2;c++){box(xx+c*w/2,rowY+r*rowH,w/2,rowH);text(r?(c?"CM":"METRES"):(c?"INCHES":"FEET"),xx+c*w/2+5,rowY+r*rowH+rowH-23,w/2-10,rigid?16:12,true);}};
    if(rigid)heightFields(x,1409,split-x,139);else{heightFields(x,1093,(split-x)/2,121);heightFields(x+(split-x)/2,1093,(split-x)/2,121);for(let i=0;i<4;i++)heightFields(x+i*(right-x)/4,1214,(right-x)/4,117);}
    box(split,hy,conversion-split,rigid?174:149);placements.push({crop:rigid?[691,1383,214,161]:[598,1068,178,143],target:rigid?[691,1383,214,161]:[598,1068,178,143]});
    band("HEIGHT CONVERSION TABLE (Feet & Inches to Metres)",conversion,hy,right-conversion,rigid?35:28,rigid?16:12.5);
    const cy=hy+(rigid?35:28),ch=rigid?139:121;box(conversion,cy,right-conversion,ch);const table=[['16\'6" = 5.03m','16\'0" = 4.88m','15\'6" = 4.72m','15\'0" = 4.57m','14\'6" = 4.42m'],['14\'0" = 4.27m','13\'6" = 4.11m','13\'0" = 3.96m','12\'6" = 3.81m','12\'0" = 3.66m'],['11\'6" = 3.51m','11\'0" = 3.35m','10\'0" = 3.05m','09\'0" = 2.75m']];
    for(let c=0;c<3;c++)table[c].forEach((v,r)=>text(v,conversion+7+c*(right-conversion)/3,cy+5+r*(rigid?20:17),(right-conversion)/3-8,rigid?15:12.5,true));
    box(conversion,rigid?1513:1185,right-conversion,rigid?35:29,pale);text("Avoid Bridge Strikes Check your Height",conversion,rigid?1520:1192,right-conversion,rigid?17:13.5,true,"#111111","center");
    const decY=rigid?1548:1331;band("DECLARATION I agree to comply with:-",x,decY,right-x,rigid?35:29,rigid?20:16);
    const statementY=rigid?1583:1360,statementH=rigid?91:79;box(x,statementY,right-x,statementH);
    const statements=["The Required Minimum Rest Periods","Driver's hours & working time regulations","Current European Tachograph regulations (Incl. Carrying Driver Card, Historical Charts)","Streamline policy to report all defects and damage to the vehicle, trailer & equipment to my Line Manager"];
    statements.forEach((v,i)=>text("- "+v,x+6,statementY+8+i*(rigid?19:16),right-x-12,rigid?17:14.5,true));
    const signatureY=rigid?1674:1439,signatureH=rigid?67:57;box(x,signatureY,defectW,signatureH,pale);text("DRIVER SIGNATURE",x+5,signatureY+23,defectW-10,rigid?18:15,true);box(x+defectW,signatureY,right-x-defectW,signatureH);
    band("Debriefed by (Manager / Supervisor)",x,rigid?1741:1496,right-x,rigid?34:29,rigid?19:15);
    const printY=rigid?1775:1525,printH=rigid?66:57,signatureX=rigid?696:594;
    box(x,printY,defectW,printH,pale);text("PRINT",x,printY+25,defectW,rigid?18:15,true,"#111111","center");box(x+defectW,printY,signatureX-x-defectW,printH);box(signatureX,printY,defectW,printH,pale);text("SIGNATURE",signatureX,printY+25,defectW,rigid?18:15,true,"#111111","center");box(signatureX+defectW,printY,right-signatureX-defectW,printH);
    const breakdownY=rigid?1841:1582;box(x,breakdownY,right-x,rigid?69:57);text("In the event of a breakdown, contact Streamline Logistics Group on "+transportContact+".",x+7,breakdownY+20,right-x-14,rigid?24:20,true,"#111111","center");footer();
    doc.restore();
    // Historical digital results retain their original wording; never invent answers to new paper checks.
    if(input.notes?.length||input.vehicles.some(v=>v.signature||v.signedBy||Object.keys(v.results||{}).some(k=>!k.startsWith("_")))){
      doc.addPage();let yy=24;doc.font("Helvetica-Bold").fontSize(14).fillColor(navy).text(title+" - recorded check evidence",24,yy,{width:549});yy+=28;
      const write=(v:string)=>{doc.font("Helvetica").fontSize(9);const h=doc.heightOfString(v,{width:549});if(yy+h>805){doc.addPage();yy=24;}doc.fillColor("#111111").text(v,24,yy,{width:549});yy+=h+7;};
      write(input.driver+" | "+date);for(const note of input.notes||[])write(note);
      for(const v of input.vehicles){write([v.registration,v.category,v.signedBy].filter(Boolean).join(" | "));for(const item of input.items)if(v.results?.[item.key])write(item.label+": "+v.results[item.key]);if(v.signature){if(yy+55>805){doc.addPage();yy=24;}try{doc.image(Buffer.from(v.signature.split(",")[1],"base64"),24,yy,{fit:[180,45]});}catch{write("Signature image unavailable - check the original record.");}yy+=60;}}
    }
    doc.end();
  });
  // Reuse only the supplied diagram artwork. All headings, labels, grids and numbers above are native text/paths.
  const result=await Pdf.load(buffer),source=await Pdf.load(fs.readFileSync(path.resolve(__dirname,"../../assets",rigid?"rigid-hgv-diagrams.pdf":"class1-hgv-diagrams.pdf"))),sourcePage=source.getPage(1);
  const artwork=await result.embedPage(sourcePage),damagePage=result.getPage(1);
  // Share one embedded artwork resource across every cropped view instead of duplicating the scan.
  for(const {crop:[x,y,w,h],target:[tx,ty,tw,th]} of placements){
    const ratio=tw/w,bottom=height-(ty+th)*scale,sourceBottom=height-(y+h)*scale;
    damagePage.pushOperators(pushGraphicsState(),rectangle(tx*scale,bottom,tw*scale,th*scale),clip(),endPath());
    damagePage.drawPage(artwork,{x:(tx-x*ratio)*scale,y:bottom-sourceBottom*ratio,width:597.6*ratio,height:height*ratio});
    damagePage.pushOperators(popGraphicsState());
  }
  if(!rigid)for(let i=0;i<=3;i++){const x=(24+i*(1168-24)/3)*scale;result.getPage(1).drawLine({start:{x,y:height-484*scale},end:{x,y:height-827*scale},thickness:0.35});}
  return Buffer.from(await result.save());
}
