import { z } from "zod";
import { Prisma } from "@prisma/client";
import type { Router } from "express";
import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import crypto from "crypto";
import { prisma } from "./prisma";
import { centralAdminAccess } from "./centralAdmin";

export class StaffProfileError extends Error {}
export const staffUsernameSchema = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,29}$/, "Use a login username of 3 to 30 letters, numbers, dots, underscores or hyphens.");
export const staffDocumentSlots = ["passportPicture", "passportCover", "proofOfAddress", "proofOfNI"] as const;
const field = z.string().trim().max(200).default("");
export const staffProfileSchema = z.object({
  title: z.enum(["Mr", "Mrs", "Miss", "Ms", "Mx", "Dr"]).default("Mr"),
  firstName: field, middleName: field, lastName: field,
  dateOfBirth: z.string().default("").refine(value => !value || /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value && value <= new Date().toISOString().slice(0, 10), "Enter a valid date of birth."),
  licenceNumber: field, licenceIssueNumber: field, addressLine1: field, town: field, county: field, postcode: field,
  nationalInsuranceNumber: field, phone: field, nextOfKin: field, nextOfKinPhone: field,
  relationship: z.enum(["", "Spouse", "Partner", "Parent", "Sibling", "Child", "Friend", "Other"]).default(""),
  employmentStatus: z.enum(["ACTIVE", "SUSPENDED", "LEFT"]).default("ACTIVE"),
  documents: z.object(Object.fromEntries(staffDocumentSlots.map(slot => [slot, z.string().max(100).optional()])) as Record<typeof staffDocumentSlots[number], z.ZodOptional<z.ZodString>>).default({}),
});
export async function validateStaffProfile(tx: Prisma.TransactionClient, raw: unknown, staffId: string | null, actorId: string) {
  if (raw === undefined) return undefined;
  const profile = staffProfileSchema.parse(raw), ids = Object.values(profile.documents).filter((v): v is string => !!v);
  if (new Set(ids).size !== ids.length) throw new StaffProfileError("Use a separate supporting document for each slot.");
  if (ids.length) {
    await tx.$queryRaw`SELECT "id" FROM "DriverOfficeRecord" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
    const documents = await tx.driverOfficeRecord.findMany({ where: { id: { in: ids }, kind: "STAFF_DOCUMENT" } });
    if (documents.length !== ids.length || Object.entries(profile.documents).some(([slot, id]) => {
      if (!id) return false;
      const doc = documents.find(row => row.id === id), data = doc?.payload as { slot?: string; staffId?: string } | undefined;
      return !doc || data?.slot !== slot || (data.staffId ? data.staffId !== staffId : doc.createdBy !== actorId);
    })) throw new StaffProfileError("Use supporting documents uploaded for this staff member.");
  }
  return profile;
}
export async function bindStaffDocuments(tx: Prisma.TransactionClient, profile: z.infer<typeof staffProfileSchema> | undefined, staffId: string) {
  for (const id of Object.values(profile?.documents || {}).filter(Boolean)) {
    const doc = await tx.driverOfficeRecord.findUniqueOrThrow({ where: { id } });
    await tx.driverOfficeRecord.update({ where: { id }, data: { payload: { ...(doc.payload as Prisma.JsonObject), staffId } } });
  }
}
function configureStorage() {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) throw new Error("Document storage is not configured.");
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
}
export function registerStaffDocuments(router: Router) {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
  router.post("/staff-documents", async (req, res) => {
    const admin = centralAdminAccess(req).admin;
    if (admin?.role !== "SUPER_ADMIN") return void res.status(403).json({ message: "Only a super admin can manage staff documents." });
    try {
      configureStorage();
      await new Promise<void>((resolve, reject) => upload.single("file")(req, res, error => error ? reject(new Error("Choose one image or PDF up to 12 MB.")) : resolve()));
      const file = req.file, slot = String(req.body.slot || ""), staffId = String(req.body.staffId || "").slice(0, 100);
      if (!file || !staffDocumentSlots.includes(slot as typeof staffDocumentSlots[number])) throw new Error("Choose a supporting document slot and file.");
      const header = file.buffer.subarray(0, 12);
      const valid = file.mimetype === "application/pdf" ? header.subarray(0, 5).toString() === "%PDF-" : file.mimetype === "image/jpeg" ? header[0] === 255 && header[1] === 216 && header[2] === 255 : file.mimetype === "image/png" ? header.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : file.mimetype === "image/webp" && header.subarray(0, 4).toString() === "RIFF" && header.subarray(8, 12).toString() === "WEBP";
      if (!valid) throw new Error("Choose a valid JPEG, PNG, WebP image or PDF.");
      if (staffId && !await prisma.adminUser.findUnique({ where: { id: staffId }, select: { id: true } })) throw new Error("Staff member not found.");
      const asset = await new Promise<{ public_id: string; resource_type: string }>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({ folder: "streamline-logistics/staff-documents", type: "authenticated", resource_type: file.mimetype === "application/pdf" ? "raw" : "image" }, (error, result) => error || !result ? reject(new Error("Document upload failed. Retry uploading.")) : resolve(result));
        stream.end(file.buffer);
      });
      const record = await prisma.driverOfficeRecord.create({ data: { kind: "STAFF_DOCUMENT", recordKey: crypto.randomUUID(), createdBy: admin.id, payload: { publicId: asset.public_id, resourceType: asset.resource_type, mimeType: file.mimetype, name: file.originalname.slice(0, 200), slot, staffId } } });
      res.json({ id: record.id, name: file.originalname });
    } catch (error) { res.status(400).json({ message: error instanceof Error ? error.message : "Unable to upload staff document." }); }
  });
  router.get("/staff-documents/:id", async (req, res) => {
    const admin = centralAdminAccess(req).admin;
    if (admin?.role !== "SUPER_ADMIN") return void res.status(403).json({ message: "Only a super admin can view staff documents." });
    try {
      const record = await prisma.driverOfficeRecord.findFirst({ where: { id: req.params.id, kind: "STAFF_DOCUMENT" } });
      if (!record) return void res.status(404).json({ message: "Supporting document not found." });
      const asset = record.payload as { publicId: string; resourceType: "image" | "raw"; mimeType: string };
      configureStorage();
      const url = cloudinary.url(asset.publicId, { resource_type: asset.resourceType, type: "authenticated", secure: true, sign_url: true });
      const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
      if (!response.ok) throw new Error("Unable to open stored staff document.");
      res.setHeader("Cache-Control", "no-store"); res.setHeader("Content-Type", asset.mimeType); res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(Buffer.from(await response.arrayBuffer()));
    } catch { res.status(502).json({ message: "Unable to open staff document. Retry." }); }
  });
}
