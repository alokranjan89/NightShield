import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildAllowedOrigins,
  createOriginValidator,
  isAllowedOrigin,
} from "../src/config/origin.js";

const allowedOrigins = buildAllowedOrigins({
  CORS_ORIGIN: "https://nightshield.vercel.app",
  CLIENT_URL: "http://localhost:5173",
});

test("allows an exact configured production origin", () => {
  assert.equal(isAllowedOrigin("https://nightshield.vercel.app", allowedOrigins), true);
});

test("allows an exact configured localhost origin", () => {
  assert.equal(isAllowedOrigin("http://localhost:5173", allowedOrigins), true);
});

test("rejects an unconfigured origin", () => {
  assert.equal(isAllowedOrigin("https://unconfigured.example", allowedOrigins), false);
});

test("rejects a lookalike Vercel hostname", () => {
  assert.equal(
    isAllowedOrigin("https://nightshield.vercel.app.attacker.example", allowedOrigins),
    false
  );
});

test("rejects an unconfigured hostname containing .vercel.app", () => {
  assert.equal(isAllowedOrigin("https://attacker.vercel.app", allowedOrigins), false);
});

test("does not grant browser CORS access to requests without an Origin header", () => {
  assert.equal(isAllowedOrigin(undefined, allowedOrigins), false);

  let result;
  createOriginValidator(allowedOrigins)(undefined, (error, allowOrigin) => {
    result = { error, allowOrigin };
  });

  assert.deepEqual(result, { error: null, allowOrigin: false });
});

test("uses the shared policy for Socket.IO and rejects unconfigured origins", () => {
  let result;
  createOriginValidator(allowedOrigins)(
    "https://attacker.vercel.app",
    (error, allowOrigin) => {
      result = { error, allowOrigin };
    }
  );

  assert.match(result.error.message, /CORS origin not allowed/);
  assert.equal(result.allowOrigin, undefined);
});
