import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
const router = Router();
const enquiry = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().email().max(254),
 phone: z.string().trim().max(100).optional(), service: z.string().trim().max(200).optional(),
 pickup: z.string().trim().max(500).optional(), delivery: z.string().trim().max(500).optional(), message: z.string().trim().min(1).max(10000) });
router.post("/", async (req, res) => {
  const parsed = enquiry.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ success: false, message: "Enter your name, a valid email address and enquiry message." });
  try {
    await prisma.contactEnquiry.create({ data: parsed.data });
    res.json({ success: true, message: "Your enquiry has been received. Our team will contact you." });
  } catch { res.status(503).json({ success: false, message: "Unable to save your enquiry. Please retry or call our team." }); }
});
export default router;
