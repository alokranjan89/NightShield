import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import {
  createSOS,
  getSOSEvidenceAccess,
  getSOSHistory,
  resolveSOS,
  uploadSOSEvidence,
} from "../controllers/sosController.js";
import {
  allowGuestOrMatchingBodyUserId,
  optionalAuthenticatedUser,
  requireAuthenticatedUser,
  requireMatchingParamUserId,
} from "../middleware/authMiddleware.js";
import upload, { handleEvidenceUploadError } from "../middleware/uploadMiddleware.js";

const router = express.Router();
const sosCreateLimiter = rateLimit({
  windowMs: Number(process.env.SOS_RATE_LIMIT_WINDOW_MS) || 60 * 1000,
  max: Number(process.env.SOS_RATE_LIMIT_MAX_REQUESTS) || 20,
  standardHeaders: true,
  legacyHeaders: false,
});
const evidenceUploadLimiter = rateLimit({
  windowMs: Number(process.env.SOS_EVIDENCE_UPLOAD_WINDOW_MS) || 15 * 60 * 1000,
  max: Number(process.env.SOS_EVIDENCE_UPLOADS_PER_WINDOW) || 30,
  keyGenerator: (req) => req.auth?.userId || ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many evidence uploads. Please retry later." },
});

router.post("/", sosCreateLimiter, optionalAuthenticatedUser, allowGuestOrMatchingBodyUserId, createSOS);
router.get("/history/:userId", requireAuthenticatedUser, requireMatchingParamUserId, getSOSHistory);
router.patch("/:id/resolve", requireAuthenticatedUser, resolveSOS);
router.post("/evidence", requireAuthenticatedUser, evidenceUploadLimiter, upload.single("file"), handleEvidenceUploadError, uploadSOSEvidence);
router.get("/evidence/:sosId/access", requireAuthenticatedUser, getSOSEvidenceAccess);

export default router;
