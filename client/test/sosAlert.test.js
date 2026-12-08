import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getAlertLocation,
  getAlertTitle,
  getReceiverDetails,
} from "../src/utils/sosAlert.js";

test("receiver UI helpers consume the minimal SOS alert payload", () => {
  const event = {
    id: "sos-1",
    type: "Emergency SOS",
    status: "Active",
    createdAt: "2026-12-07T08:00:00.000Z",
    message: "A nearby user triggered an SOS.",
    sender: "Nearby user",
    source: "manual",
    location: { lat: 12.9, lng: 77.5 },
  };

  assert.equal(getAlertTitle(event, false), "Nearby user");
  assert.deepEqual(getReceiverDetails(event), {
    senderName: "Nearby user",
    source: "manual",
  });
  assert.deepEqual(getAlertLocation(event), { lat: 12.9, lng: 77.5 });
});

test("receiver UI ignores private legacy payload fields", () => {
  const event = {
    sender: "Nearby user",
    source: "manual",
    senderEmail: "private@example.test",
    payload: {
      user: { email: "private@example.test" },
      targetContact: { phone: "private-phone" },
    },
    sos: { userEmail: "private@example.test" },
  };

  assert.deepEqual(getReceiverDetails(event), {
    senderName: "Nearby user",
    source: "manual",
  });
  assert.equal(getAlertTitle(event, false), "Nearby user");
  assert.equal(getAlertLocation(event), null);
});
