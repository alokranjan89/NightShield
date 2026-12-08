import SOS from "../models/SOS.js";
import User from "../models/User.js";
import cloudinary from "../config/cloudinary.js";
import { unlink } from "node:fs/promises";
import { MAX_EVIDENCE_PER_SOS, validateEvidenceFile } from "../middleware/uploadMiddleware.js";
import { getIO, getUserSocketIds } from "../socketStore.js";

const DEFAULT_NEARBY_RADIUS_METERS = 20000;

function normalizeCoordinate(value) {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : null;
}

function buildAlertPayload({ sos, source, location }) {
  return {
    id: sos._id.toString(),
    type: "Emergency SOS",
    status: "Active",
    createdAt: sos.createdAt,
    message: "A nearby user triggered an SOS.",
    sender: "Nearby user",
    source: source || "manual",
    location,
  };
}

function formatSOSResponse(sos) {
  const safeSOS = typeof sos.toObject === "function" ? sos.toObject() : { ...sos };
  const safeEvidence = (safeSOS.evidence || []).map(({ url: _url, ...entry }) => entry);
  safeSOS.evidence = safeEvidence;
  return {
    id: sos._id.toString(),
    type: "Emergency SOS",
    status: sos.status === "resolved" ? "Resolved" : "Active",
    createdAt: sos.createdAt,
    resolvedAt: sos.resolvedAt,
    message: sos.status === "resolved"
      ? "SOS session resolved"
      : sos.nearbyUsers > 0
      ? "SOS created and nearby recipients were notified."
      : "SOS created; no nearby recipients were notified.",
    sender: sos.userName || "Unknown user",
    senderEmail: sos.userEmail || "",
    senderId: sos.userId,
    source: sos.source || "manual",
    targetContact: sos.targetContact || null,
    contactsCount: sos.contactsCount || 0,
    contactsNotified: sos.contactsNotified || 0,
    nearbyUsers: sos.nearbyUsers || 0,
    location: sos.location || null,
    evidence: safeEvidence,
    sos: safeSOS,
  };
}

function sanitizeFolderSegment(value, fallback) {
  return String(value || fallback)
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || fallback;
}

async function uploadFileToCloudinary({ path, folder, resourceType }) {
  return cloudinary.uploader.upload(path, {
    folder,
    resource_type: resourceType,
    type: "authenticated",
    timeout: Number(process.env.SOS_EVIDENCE_PROVIDER_TIMEOUT_MS) || 60000,
  });
}

function getEvidenceUrl(evidence) {
  return cloudinary.utils.private_download_url(evidence.publicId, evidence.format, {
    type: "authenticated",
    resource_type: evidence.resourceType,
    expires_at: Math.floor(Date.now() / 1000) + 300,
  });
}

let evidenceUploadsInFlight = 0;

export const createSOS = async (req, res) => {
  try {
    const io = getIO();
    const { userId, user, location, source, contacts = [], targetContact = null } = req.body;
    const lat = normalizeCoordinate(req.body.lat ?? location?.lat ?? location?.latitude);
    const lng = normalizeCoordinate(req.body.lng ?? location?.lng ?? location?.longitude);
    const normalizedLocation = lat != null && lng != null ? { lat, lng } : null;
    const nearbyRadiusMeters = Number(process.env.SOS_NEARBY_RADIUS_METERS) || DEFAULT_NEARBY_RADIUS_METERS;

    if (!userId) {
      return res.status(400).json({ message: "userId is required" });
    }

    const sos = new SOS({
      userId,
      userName: user?.name || "",
      userEmail: user?.email || "",
      source: source || "manual",
      location: normalizedLocation || undefined,
      contactsCount: contacts.length,
      contactsNotified: 0,
      nearbyUsers: 0,
      targetContact: targetContact
        ? {
            name: targetContact.name || "",
            phone: targetContact.phone || "",
            relation: targetContact.relation || "",
          }
        : undefined,
    });

    await sos.save();

    let eligibleNearbyUserIds = [];
    if (normalizedLocation) {
      const matchedUsers = await User.find({
        location: {
          $near: {
            $geometry: {
              type: "Point",
              coordinates: [lng, lat],
            },
            $maxDistance: nearbyRadiusMeters,
          },
        },
      });

      eligibleNearbyUserIds = [
        ...new Set(
          matchedUsers
            .map((nearbyUser) => nearbyUser.userId)
            .filter((nearbyUserId) => nearbyUserId && nearbyUserId !== userId)
        ),
      ];
    }

    const notifiedUserIds = [];
    eligibleNearbyUserIds.forEach((nearbyUserId) => {
      const socketIds = getUserSocketIds(nearbyUserId);

      if (io && socketIds.length > 0) {
        const payload = buildAlertPayload({
          sos,
          source,
          location: normalizedLocation,
        });

        socketIds.forEach((socketId) => {
          io.to(socketId).emit("SOS_ALERT", payload);
        });

        notifiedUserIds.push(nearbyUserId);
      }
    });

    sos.notifiedUserIds = notifiedUserIds;
    sos.nearbyUsers = notifiedUserIds.length;
    await sos.save();

    res.status(201).json({
      ...formatSOSResponse(sos),
      payload: req.body,
    });
  } catch (error) {
    res.status(500).json({ message: error.message, error: error.message });
  }
};

export const resolveSOS = async (req, res) => {
  try {
    const io = getIO();
    const { id } = req.params;
    const authUserId = req.auth?.userId;

    const existingSOS = await SOS.findById(id);

    if (!existingSOS) {
      return res.status(404).json({ message: "SOS not found" });
    }

    if (!authUserId || existingSOS.userId !== authUserId) {
      return res.status(403).json({ message: "Forbidden: you cannot resolve this SOS" });
    }

    const sos = await SOS.findByIdAndUpdate(
      id,
      { status: "resolved", resolvedAt: new Date() },
      { new: true }
    );

    (sos.notifiedUserIds || []).forEach((userId) => {
      const socketIds = getUserSocketIds(userId);
      socketIds.forEach((socketId) => {
        io?.to(socketId).emit("SOS_RESOLVED", {
          id: sos._id.toString(),
          status: "Resolved",
          message: "SOS session ended by sender.",
        });
      });
    });

    return res.status(200).json({
      ...formatSOSResponse(sos),
    });
  } catch (error) {
    return res.status(500).json({ message: error.message, error: error.message });
  }
};

export const uploadSOSEvidence = async (req, res) => {
  let uploadedAsset;
  let uploadSlotAcquired = false;
  try {
    const file = req.file;
    const authUserId = req.auth?.userId;
    const { sosId, mediaType = "photo", captureAt = "" } = req.body || {};

    if (!authUserId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (!sosId) {
      return res.status(400).json({ message: "sosId is required" });
    }

    if (typeof sosId !== "string" || !/^[a-fA-F0-9]{24}$/.test(sosId)) {
      return res.status(400).json({ message: "Invalid sosId" });
    }

    if (!file) {
      return res.status(400).json({ message: "media file is required" });
    }

    if (!["photo", "video"].includes(mediaType)) {
      return res.status(400).json({ message: "mediaType must be photo or video" });
    }

    try {
      await validateEvidenceFile(file, mediaType);
    } catch {
      return res.status(415).json({ message: "File content does not match a supported evidence type." });
    }

    const ownedSOS = await SOS.findOne({ _id: sosId, userId: authUserId });

    if (!ownedSOS) {
      return res.status(404).json({ message: "SOS not found" });
    }

    if ((ownedSOS.evidence || []).length >= MAX_EVIDENCE_PER_SOS) {
      return res.status(409).json({ message: `This SOS already has the maximum of ${MAX_EVIDENCE_PER_SOS} evidence files.` });
    }

    if (evidenceUploadsInFlight >= 2) {
      return res.status(429).json({ message: "Evidence uploads are busy. Please retry shortly." });
    }

    const evidenceFolder = [
      "nightshield",
      "sos-evidence",
      sanitizeFolderSegment(authUserId, "unknown-user"),
      sanitizeFolderSegment(sosId, "session"),
    ].join("/");

    const resourceType = mediaType === "video" ? "video" : "image";
    evidenceUploadsInFlight += 1;
    uploadSlotAcquired = true;
    const result = await uploadFileToCloudinary({
      path: file.path,
      folder: evidenceFolder,
      resourceType,
    });
    uploadedAsset = { publicId: result.public_id, resourceType };

    const evidenceEntry = {
      publicId: result.public_id,
      url: "",
      mediaType,
      resourceType,
      bytes: result.bytes,
      format: result.format,
      width: result.width || null,
      height: result.height || null,
      duration: result.duration || null,
      createdAt: captureAt || new Date().toISOString(),
    };

    const updatedSOS = await SOS.findOneAndUpdate(
      {
        _id: sosId,
        userId: authUserId,
        $expr: {
          $lt: [{ $size: { $ifNull: ["$evidence", []] } }, MAX_EVIDENCE_PER_SOS],
        },
      },
      { $push: { evidence: evidenceEntry } },
      { new: true }
    );

    if (!updatedSOS) {
      await cloudinary.uploader.destroy(result.public_id, { resource_type: resourceType, type: "authenticated", invalidate: true });
      uploadedAsset = null;
      return res.status(409).json({ message: `This SOS already has the maximum of ${MAX_EVIDENCE_PER_SOS} evidence files.` });
    }

    return res.status(201).json({
      id: result.asset_id,
      publicId: result.public_id,
      mediaType,
      resourceType,
      bytes: result.bytes,
      format: result.format,
      width: result.width || null,
      height: result.height || null,
      duration: result.duration || null,
      createdAt: captureAt || new Date().toISOString(),
      sosId: updatedSOS?._id?.toString() || sosId,
    });
  } catch (error) {
    if (uploadedAsset) {
      try {
        await cloudinary.uploader.destroy(uploadedAsset.publicId, {
          resource_type: uploadedAsset.resourceType,
          type: "authenticated",
          invalidate: true,
        });
      } catch {
        console.error("SOS evidence cleanup failed");
      }
    }
    console.error("SOS evidence upload failed:", error?.name || "UnknownError");
    if (error?.http_code === 429 || error?.name === "TimeoutError") {
      return res.status(503).json({ message: "Evidence storage is temporarily unavailable. Please retry." });
    }
    return res.status(500).json({
      message: "Unable to upload SOS evidence",
    });
  } finally {
    if (uploadSlotAcquired) evidenceUploadsInFlight -= 1;
    if (req.file?.path) await unlink(req.file.path).catch(() => {});
  }
};

export const getSOSEvidenceAccess = async (req, res) => {
  try {
    const { sosId } = req.params;
    const { publicId } = req.query;
    const authUserId = req.auth?.userId;
    if (!/^[a-fA-F0-9]{24}$/.test(sosId)) return res.status(400).json({ message: "Invalid sosId" });
    if (typeof publicId !== "string" || !publicId || publicId.length > 512) return res.status(400).json({ message: "Invalid evidence ID" });

    const sos = await SOS.findOne({ _id: sosId, userId: authUserId });
    if (!sos) return res.status(404).json({ message: "SOS not found" });

    const evidence = (sos.evidence || []).find((entry) => entry.publicId === publicId);
    if (!evidence) return res.status(404).json({ message: "Evidence not found" });

    return res.status(200).json({ url: getEvidenceUrl(evidence), expiresIn: 300 });
  } catch {
    return res.status(503).json({ message: "Evidence is temporarily unavailable." });
  }
};

export const getSOSHistory = async (req, res) => {
  try {
    const { userId } = req.params;

    if (!userId) {
      return res.status(400).json({ message: "userId is required" });
    }

    const sessions = await SOS.find({ userId }).sort({ createdAt: -1 }).limit(25);

    return res.status(200).json(sessions.map((sos) => formatSOSResponse(sos)));
  } catch (error) {
    return res.status(500).json({ message: error.message, error: error.message });
  }
};
