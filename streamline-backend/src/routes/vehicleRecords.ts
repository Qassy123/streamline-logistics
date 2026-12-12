import express from "express";
import multer from "multer";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticateDriver, DriverPortalError, requestId, text } from "../lib/driverPortal";
import { takeVehicle, returnVehicle, handoverInclude } from "../lib/vehicleHandovers";
import { evidenceLinks, storeEvidence } from "../lib/operationalEvidence";

export const driverVehicleRecords = express.Router();
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:1,fields:10}});
type Handler=(req:express.Request,res:express.Response)=>Promise<unknown>;
function route(handler:Handler):express.RequestHandler{return async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try{
    const driver=await authenticateDriver(req.headers.authorization);if(!driver)throw new DriverPortalError(401,"Sign in to the driver portal.");res.locals.driver=driver;
    await handler(req,res);
  }catch(e){if(e instanceof DriverPortalError)return void res.status(e.status).json({error:e.message});
    if(e instanceof Prisma.PrismaClientKnownRequestError&&["P2002","P2034","P2010","P2004"].includes(e.code))return void res.status(409).json({error:"This record changed. Refresh and retry with the same request identifier."});
    console.error("Vehicle/evidence record operation failed",e);res.status(500).json({error:"Unable to confirm this update. Keep your draft and retry."});
  }
};}
function pageNumber(value:unknown){const n=value==null?1:Number(value);if(!Number.isInteger(n)||n<1||n>10000)throw new DriverPortalError(400,"Invalid page.");return n;}
driverVehicleRecords.get("/",route(async(req,res)=>{
  const driver=res.locals.driver,page=pageNumber(req.query.page),where={driverId:driver.id};
  const [handovers,total,bookings,openHandover]=await Promise.all([prisma.vehicleHandover.findMany({where,include:handoverInclude,orderBy:[{takenAt:"desc"},{id:"asc"}],skip:(page-1)*25,take:25}),prisma.vehicleHandover.count({where}),prisma.booking.findMany({where:{driverId:driver.id,vehicleId:driver.vehicleId||"none",status:{in:["CONFIRMED","ASSIGNED","IN_PROGRESS"]}},select:{id:true,reference:true},orderBy:{collectionDate:"asc"},take:100}),prisma.vehicleHandover.findFirst({where:{driverId:driver.id,returnedAt:null},include:handoverInclude})]);
  res.json(evidenceLinks({handovers,openHandover,bookings,vehicle:driver.vehicle?{id:driver.vehicle.id,name:driver.vehicle.name,registration:driver.vehicle.registration,mileage:driver.vehicle.mileage}:null,page,total,pages:Math.ceil(total/25)}));
}));
driverVehicleRecords.get("/receipt/:requestId",route(async(req,res)=>{
  const handover=await prisma.vehicleHandover.findFirst({where:{driverId:res.locals.driver.id,requestId:requestId(req.params.requestId)},include:handoverInclude});
  res.json({handover:handover?evidenceLinks(handover):null});
}));
driverVehicleRecords.post("/photo",route(async(req,res)=>{
  await new Promise<void>((resolve,reject)=>upload.single("file")(req,res,e=>e?reject(new DriverPortalError(400,"Upload one image no larger than 8 MB.")):resolve()));
  const driverId=res.locals.driver.id,vehicleId=text(req.body.vehicleId,100),handoverId=text(req.body.handoverId,100)||null,purpose=handoverId?"RETURN":"HANDOVER",recordRequestId=requestId(req.body.recordRequestId);
  const permitted=async(tx:Prisma.TransactionClient)=>{
    if(handoverId){const row=await tx.vehicleHandover.findFirst({where:{id:handoverId,driverId,vehicleId,returnedAt:null}});if(!row)throw new DriverPortalError(409,"This return is no longer open for you.");}
    else{const driver=await tx.driver.findUnique({where:{id:driverId},include:{vehicle:true}});if(!driver?.active||driver.vehicleId!==vehicleId||!driver.vehicle?.active)throw new DriverPortalError(409,"This active van is no longer assigned to you.");}
  };
  await prisma.$transaction(permitted);
  const media=await storeEvidence(req.file,{driverId,vehicleId,handoverId,recordRequestId,purpose,kind:"photo",requestId:requestId(req.body.requestId)},`streamline-logistics/handovers/${driverId}/${vehicleId}/${handoverId||"take"}`,permitted);
  res.json({url:media.url,uploadedAt:media.createdAt});
}));
driverVehicleRecords.post("/",route(async(req,res)=>res.json({handover:evidenceLinks(await takeVehicle(res.locals.driver.id,req.body)),message:"Possession recorded. Vehicle assignment stays under dispatch control."})));
driverVehicleRecords.post("/:id/return",route(async(req,res)=>res.json({handover:evidenceLinks(await returnVehicle(res.locals.driver.id,text(req.params.id,100),req.body)),message:"Vehicle returned. Dispatch can receive and approve this record."})));
driverVehicleRecords.get("/:id",route(async(req,res)=>{
  const handover=await prisma.vehicleHandover.findFirst({where:{id:text(req.params.id,100),driverId:res.locals.driver.id},include:handoverInclude});
  if(!handover)throw new DriverPortalError(404,"Handover not found.");res.json({handover:evidenceLinks(handover)});
}));
