import assert from "node:assert/strict";
import { test } from "node:test";
import { createSOS, resolveSOS } from "../src/controllers/sosController.js";
import { registerUserSocket, setIO, unregisterSocket } from "../src/socketStore.js";
import SOS from "../src/models/SOS.js";
import User from "../src/models/User.js";

const senderId = "sender-user";
const nearbyUserId = "nearby-user";
const unrelatedUserId = "unrelated-user";

function createRequest({ location = { lat: 12.9, lng: 77.5 } } = {}) {
  return {
    body: {
      userId: senderId,
      user: {
        id: senderId,
        name: "Sender Name",
        email: "private@example.test",
        token: "private-token",
        password: "private-password",
      },
      source: "manual",
      contacts: [{ name: "Private Contact", phone: "private-phone" }],
      targetContact: {
        name: "Private Contact",
        phone: "private-phone",
        relation: "Friend",
      },
      location,
    },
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

function setupSocketStore(t, connectedUsers = {}) {
  const emitted = [];
  const socketIds = Object.values(connectedUsers).flat();

  setIO({
    to(socketId) {
      return {
        emit(eventName, payload) {
          emitted.push({ socketId, eventName, payload });
        },
      };
    },
  });

  Object.entries(connectedUsers).forEach(([userId, userSocketIds]) => {
    userSocketIds.forEach((socketId) => registerUserSocket(userId, socketId));
  });

  t.after(() => {
    socketIds.forEach(unregisterSocket);
    setIO(null);
  });

  return emitted;
}

function mockSave(t) {
  const savedRecords = [];
  t.mock.method(SOS.prototype, "save", async function save() {
    savedRecords.push(this);
    return this;
  });
  return savedRecords;
}

test("no eligible nearby recipients means no broadcast and the SOS is preserved", async (t) => {
  const savedRecords = mockSave(t);
  const emitted = setupSocketStore(t, {
    [unrelatedUserId]: ["unrelated-socket"],
  });
  t.mock.method(User, "find", async () => []);

  const res = createResponse();
  await createSOS(createRequest(), res);

  assert.equal(res.statusCode, 201);
  assert.equal(savedRecords.length, 2);
  assert.equal(savedRecords[0].userId, senderId);
  assert.equal(savedRecords[0].nearbyUsers, 0);
  assert.deepEqual(savedRecords[0].notifiedUserIds, []);
  assert.equal(res.body.nearbyUsers, 0);
  assert.equal(res.body.message, "SOS created; no nearby recipients were notified.");
  assert.deepEqual(emitted, []);
});

test("only explicitly eligible connected recipients receive an SOS alert", async (t) => {
  mockSave(t);
  const emitted = setupSocketStore(t, {
    [nearbyUserId]: ["nearby-socket-1", "nearby-socket-2"],
    [unrelatedUserId]: ["unrelated-socket"],
  });
  t.mock.method(User, "find", async () => [
    { userId: senderId },
    { userId: nearbyUserId },
    { userId: nearbyUserId },
  ]);

  const res = createResponse();
  await createSOS(createRequest(), res);

  assert.deepEqual(
    emitted.map(({ socketId }) => socketId).sort(),
    ["nearby-socket-1", "nearby-socket-2"]
  );
  assert.ok(emitted.every(({ eventName }) => eventName === "SOS_ALERT"));
  assert.equal(res.body.nearbyUsers, 1);
});

test("SOS alert payload contains only purpose-specific fields", async (t) => {
  mockSave(t);
  const emitted = setupSocketStore(t, {
    [nearbyUserId]: ["nearby-socket"],
  });
  t.mock.method(User, "find", async () => [{ userId: nearbyUserId }]);

  const res = createResponse();
  await createSOS(createRequest(), res);

  const payload = emitted[0].payload;
  assert.deepEqual(Object.keys(payload).sort(), [
    "createdAt",
    "id",
    "location",
    "message",
    "sender",
    "source",
    "status",
    "type",
  ]);
  assert.equal(payload.sender, "Nearby user");
  assert.deepEqual(payload.location, { lat: 12.9, lng: 77.5 });

  const serializedPayload = JSON.stringify(payload);
  for (const privateValue of [
    "private@example.test",
    "private-token",
    "private-password",
    "private-phone",
    "targetContact",
    "sender-user",
  ]) {
    assert.ok(!serializedPayload.includes(privateValue));
  }
});

test("missing location does not query or broadcast to connected users", async (t) => {
  const savedRecords = mockSave(t);
  const emitted = setupSocketStore(t, {
    [unrelatedUserId]: ["unrelated-socket"],
  });
  let userLookups = 0;
  t.mock.method(User, "find", async () => {
    userLookups += 1;
    return [{ userId: unrelatedUserId }];
  });

  const res = createResponse({ location: null });
  await createSOS(createRequest({ location: null }), res);

  assert.equal(userLookups, 0);
  assert.deepEqual(emitted, []);
  assert.equal(savedRecords.length, 2);
  assert.equal(res.body.message, "SOS created; no nearby recipients were notified.");
});

test("SOS resolved events remain minimal", async (t) => {
  const sosId = "507f1f77bcf86cd799439011";
  const existingSOS = {
    _id: { toString: () => sosId },
    userId: senderId,
    userName: "Private Sender Name",
    userEmail: "private@example.test",
    notifiedUserIds: [nearbyUserId],
    evidence: [],
  };
  const emitted = setupSocketStore(t, {
    [nearbyUserId]: ["nearby-socket"],
  });
  t.mock.method(SOS, "findById", async () => existingSOS);
  t.mock.method(SOS, "findByIdAndUpdate", async () => ({
    ...existingSOS,
    status: "resolved",
    resolvedAt: new Date(),
  }));

  const res = createResponse();
  await resolveSOS(
    { params: { id: sosId }, auth: { userId: senderId } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(Object.keys(emitted[0].payload).sort(), [
    "id",
    "message",
    "status",
  ]);
  assert.equal(emitted[0].eventName, "SOS_RESOLVED");
});
