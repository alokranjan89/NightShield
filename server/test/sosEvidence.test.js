import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import cloudinary from "../src/config/cloudinary.js";
import { getSOSEvidenceAccess, uploadSOSEvidence } from "../src/controllers/sosController.js";
import { MAX_EVIDENCE_PER_SOS } from "../src/middleware/uploadMiddleware.js";
import SOS from "../src/models/SOS.js";

const ownerId = "user-owner";
const otherUserId = "user-other";
const sosId = "507f1f77bcf86cd799439011";
const cloudinaryResult = {
  asset_id: "asset-1",
  public_id: "evidence-1",
  secure_url: "https://example.test/evidence-1",
  bytes: 42,
  format: "jpg",
};

function createRequest({ userId = ownerId, requestUserId = "body-user", id = sosId } = {}) {
  const filePath = path.join(tmpdir(), `nightshield-test-${randomUUID()}.upload`);
  writeFileSync(filePath, Buffer.from([0xff, 0xd8, 0xff, 0x00]));
  return {
    auth: userId ? { userId } : undefined,
    body: { userId: requestUserId, sosId: id },
    file: { path: filePath, size: 4, mimetype: "image/jpeg" },
  };
}

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test("owner can upload evidence and the update is scoped to the authenticated user", async (t) => {
  let lookupFilter;
  let updateFilter;
  let uploadOptions;
  let uploadCalls = 0;

  t.mock.method(SOS, "findOne", async (filter) => {
    lookupFilter = filter;
    return { _id: sosId, userId: ownerId };
  });
  t.mock.method(SOS, "findOneAndUpdate", async (filter) => {
    updateFilter = filter;
    return { _id: { toString: () => sosId } };
  });
  t.mock.method(cloudinary.uploader, "upload", async (_path, options) => {
    uploadCalls += 1;
    uploadOptions = options;
    return cloudinaryResult;
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest({ requestUserId: otherUserId }), res);

  assert.equal(res.statusCode, 201);
  assert.equal(uploadCalls, 1);
  assert.deepEqual(lookupFilter, { _id: sosId, userId: ownerId });
  assert.equal(updateFilter._id, sosId);
  assert.equal(updateFilter.userId, ownerId);
  assert.ok(updateFilter.$expr);
  assert.ok(uploadOptions.folder.includes(ownerId));
  assert.ok(!uploadOptions.folder.includes(otherUserId));
  assert.equal(uploadOptions.type, "authenticated");
  assert.equal("url" in res.body, false);
});

test("evidence retrieval requires ownership and returns a five minute signed URL", async (t) => {
  let queryFilter;
  let downloadOptions;
  t.mock.method(SOS, "findOne", async (filter) => {
    queryFilter = filter;
    return { evidence: [{ publicId: "folder/evidence-1", format: "jpg", resourceType: "image" }] };
  });
  t.mock.method(cloudinary.utils, "private_download_url", (_id, _format, options) => {
    downloadOptions = options;
    return "https://cloudinary.test/short-lived";
  });
  const req = { auth: { userId: ownerId }, params: { sosId }, query: { publicId: "folder/evidence-1" } };
  const res = createResponse();
  await getSOSEvidenceAccess(req, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(queryFilter, { _id: sosId, userId: ownerId });
  assert.equal(downloadOptions.type, "authenticated");
  assert.equal(downloadOptions.expires_at - Math.floor(Date.now() / 1000), 300);
  assert.equal(res.body.expiresIn, 300);
});

test("another user cannot retrieve evidence URLs", async (t) => {
  let signed = false;
  t.mock.method(SOS, "findOne", async () => null);
  t.mock.method(cloudinary.utils, "private_download_url", () => { signed = true; });
  const res = createResponse();
  await getSOSEvidenceAccess({ auth: { userId: otherUserId }, params: { sosId }, query: { publicId: "evidence-1" } }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(signed, false);
});

test("evidence over the SOS file cap is rejected before provider upload", async (t) => {
  let uploadCalls = 0;
  t.mock.method(SOS, "findOne", async () => ({ evidence: Array(MAX_EVIDENCE_PER_SOS).fill({}) }));
  t.mock.method(cloudinary.uploader, "upload", async () => { uploadCalls += 1; });
  const res = createResponse();
  await uploadSOSEvidence(createRequest(), res);
  assert.equal(res.statusCode, 409);
  assert.equal(uploadCalls, 0);
});

test("failed database writes delete the authenticated Cloudinary asset", async (t) => {
  let destroyed = false;
  t.mock.method(SOS, "findOne", async () => ({ evidence: [] }));
  t.mock.method(SOS, "findOneAndUpdate", async () => { throw new Error("database failed"); });
  t.mock.method(cloudinary.uploader, "upload", async () => cloudinaryResult);
  t.mock.method(cloudinary.uploader, "destroy", async (_id, options) => {
    destroyed = options.type === "authenticated";
  });
  t.mock.method(console, "error", () => {});
  const res = createResponse();
  await uploadSOSEvidence(createRequest(), res);
  assert.equal(res.statusCode, 500);
  assert.equal(destroyed, true);
});

test("file MIME claims without matching file signatures are rejected", async (t) => {
  let uploadCalls = 0;
  t.mock.method(cloudinary.uploader, "upload", async () => { uploadCalls += 1; });
  const req = createRequest();
  writeFileSync(req.file.path, Buffer.from("not an image"));
  t.mock.method(SOS, "findOne", async () => ({ evidence: [] }));
  const res = createResponse();
  await uploadSOSEvidence(req, res);
  assert.equal(res.statusCode, 415);
  assert.equal(uploadCalls, 0);
});

test("supported image and video signatures are accepted", async (t) => {
  t.mock.method(SOS, "findOne", async () => ({ evidence: [] }));
  t.mock.method(SOS, "findOneAndUpdate", async () => ({ _id: { toString: () => sosId } }));
  t.mock.method(cloudinary.uploader, "upload", async () => cloudinaryResult);
  const samples = [
    ["image/jpeg", "photo", [0xff, 0xd8, 0xff, 0x00]],
    ["image/png", "photo", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ["image/webp", "photo", [...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]],
    ["video/mp4", "video", [0, 0, 0, 24, ...Buffer.from("ftyp"), 0, 0, 0, 0]],
    ["video/webm", "video", [0x1a, 0x45, 0xdf, 0xa3, 0x00]],
  ];
  for (const [mimetype, mediaType, signature] of samples) {
    const req = createRequest();
    req.body.mediaType = mediaType;
    req.file.mimetype = mimetype;
    writeFileSync(req.file.path, Buffer.from(signature));
    const res = createResponse();
    await uploadSOSEvidence(req, res);
    assert.equal(res.statusCode, 201, `${mimetype} should be accepted`);
  }
});

test("Cloudinary upload concurrency is capped at two requests per process", async (t) => {
  t.mock.method(SOS, "findOne", async () => ({ evidence: [] }));
  t.mock.method(SOS, "findOneAndUpdate", async () => ({ _id: { toString: () => sosId } }));
  let uploadCalls = 0;
  let releaseUploads;
  const uploadsReleased = new Promise((resolve) => { releaseUploads = resolve; });
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    await uploadsReleased;
    return cloudinaryResult;
  });
  const first = createResponse();
  const second = createResponse();
  const firstDone = uploadSOSEvidence(createRequest(), first);
  const secondDone = uploadSOSEvidence(createRequest(), second);
  while (uploadCalls < 2) await new Promise((resolve) => setTimeout(resolve, 0));
  const third = createResponse();
  await uploadSOSEvidence(createRequest(), third);
  assert.equal(third.statusCode, 429);
  assert.equal(uploadCalls, 2);
  releaseUploads();
  await Promise.all([firstDone, secondDone]);
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
});

test("another user cannot upload evidence to the owner's SOS", async (t) => {
  let uploadCalls = 0;
  t.mock.method(SOS, "findOne", async (filter) => {
    assert.deepEqual(filter, { _id: sosId, userId: otherUserId });
    return null;
  });
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    return cloudinaryResult;
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest({ userId: otherUserId }), res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { message: "SOS not found" });
  assert.equal(uploadCalls, 0);
});

test("a missing SOS record is rejected before upload", async (t) => {
  let uploadCalls = 0;
  t.mock.method(SOS, "findOne", async () => null);
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    return cloudinaryResult;
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest(), res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { message: "SOS not found" });
  assert.equal(uploadCalls, 0);
});

test("an invalid SOS ID is rejected without querying or uploading", async (t) => {
  let lookupCalls = 0;
  let uploadCalls = 0;
  t.mock.method(SOS, "findOne", async () => {
    lookupCalls += 1;
    return null;
  });
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    return cloudinaryResult;
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest({ id: "not-an-object-id" }), res);

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: "Invalid sosId" });
  assert.equal(lookupCalls, 0);
  assert.equal(uploadCalls, 0);
});

test("missing SOS ID is rejected without uploading", async (t) => {
  let uploadCalls = 0;
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    return cloudinaryResult;
  });

  const req = createRequest();
  delete req.body.sosId;
  const res = createResponse();
  await uploadSOSEvidence(req, res);

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: "sosId is required" });
  assert.equal(uploadCalls, 0);
});

test("an unauthenticated request is rejected without uploading", async (t) => {
  let lookupCalls = 0;
  let uploadCalls = 0;
  t.mock.method(SOS, "findOne", async () => {
    lookupCalls += 1;
    return null;
  });
  t.mock.method(cloudinary.uploader, "upload", async () => {
    uploadCalls += 1;
    return cloudinaryResult;
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest({ userId: null }), res);

  assert.equal(res.statusCode, 401);
  assert.equal(lookupCalls, 0);
  assert.equal(uploadCalls, 0);
});

test("database errors are not returned to the client", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(SOS, "findOne", async () => {
    throw new Error("sensitive database detail");
  });

  const res = createResponse();
  await uploadSOSEvidence(createRequest(), res);

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { message: "Unable to upload SOS evidence" });
  assert.ok(!JSON.stringify(res.body).includes("sensitive database detail"));
});
