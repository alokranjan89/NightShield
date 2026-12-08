import assert from "node:assert/strict";
import { test } from "node:test";
import { createSocketAuthMiddleware } from "../src/middleware/socketAuthMiddleware.js";

function runMiddleware(middleware, socket) {
  return new Promise((resolve) => {
    middleware(socket, (error) => resolve(error || null));
  });
}

test("rejects a socket without a token even if it supplies a user ID", async () => {
  let verifierCalls = 0;
  const middleware = createSocketAuthMiddleware({
    tokenVerifier: async () => {
      verifierCalls += 1;
      return { sub: "forged-user" };
    },
  });
  const socket = {
    handshake: { auth: { userId: "forged-user" } },
    data: {},
  };

  const error = await runMiddleware(middleware, socket);

  assert.match(error.message, /Unauthorized socket connection/);
  assert.equal(verifierCalls, 0);
  assert.equal(socket.data.userId, undefined);
});

test("sets the socket user ID only from a verified token", async () => {
  let verifiedToken;
  const middleware = createSocketAuthMiddleware({
    tokenVerifier: async (token, options) => {
      verifiedToken = { token, options };
      return { sub: "verified-user" };
    },
    secretKey: "test-secret",
  });
  const socket = {
    handshake: { auth: { token: "valid-token", userId: "forged-user" } },
    data: {},
  };

  const error = await runMiddleware(middleware, socket);

  assert.equal(error, null);
  assert.deepEqual(verifiedToken, {
    token: "valid-token",
    options: { secretKey: "test-secret" },
  });
  assert.equal(socket.data.userId, "verified-user");
});

test("rejects invalid tokens and tokens without a subject", async (t) => {
  for (const tokenVerifier of [
    async () => {
      throw new Error("invalid token");
    },
    async () => ({}),
  ]) {
    const middleware = createSocketAuthMiddleware({ tokenVerifier });
    const socket = {
      handshake: { auth: { token: "invalid-token" } },
      data: {},
    };

    const error = await runMiddleware(middleware, socket);

    assert.match(error.message, /Unauthorized socket connection/);
    assert.equal(socket.data.userId, undefined);
  }
});
