import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { once } from "node:events";
import { OAuth2Client } from "google-auth-library";

process.env.FRONTEND_ORIGINS = "http://localhost:3001";
process.env.JWT_ACCESS_SECRET = "google-auth-test-access-secret-at-least-32-characters";
process.env.JWT_REFRESH_SECRET = "google-auth-test-refresh-secret-at-least-32-characters";
process.env.GOOGLE_CLIENT_ID = "client-id.apps.googleusercontent.com";

const [{ app }, { appDataSource }, { User }, { UserTimeZoneVersion }, { RefreshToken }] = await Promise.all([
  import("../dist/app.js"), import("../dist/config/database.js"), import("../dist/entities/User.js"),
  import("../dist/entities/UserTimeZoneVersion.js"), import("../dist/entities/RefreshToken.js"),
]);

const originalVerifier = OAuth2Client.prototype.verifyIdToken;
let verifier = async () => { throw new Error("No verifier configured for test"); };
OAuth2Client.prototype.verifyIdToken = function (options) {
  assert.equal(options.audience, process.env.GOOGLE_CLIENT_ID);
  return verifier(options);
};

const server = app.listen(0);
await once(server, "listening");
const apiOrigin = `http://127.0.0.1:${server.address().port}/api`;
after(async () => { server.close(); await once(server, "close"); OAuth2Client.prototype.verifyIdToken = originalVerifier; });

function setup({ existing = null, emailOwner = null } = {}) {
  let saved = null;
  let nextId = 8801;
  let sessionCount = 0;
  const userRepo = {
    findOne: async ({ where }) => {
      const candidates = [existing, emailOwner, saved].filter(Boolean);
      if (where.id) return candidates.find((user) => user.id === where.id) ?? null;
      if (where.google_id) return candidates.find((user) => user.google_id === where.google_id) ?? null;
      const expectedEmail = typeof where.email === "string" ? where.email : where.email?.objectLiteralParameters?.googleEmail;
      return candidates.find((user) => user.email.toLowerCase() === expectedEmail?.toLowerCase()) ?? null;
    },
    create: (input) => ({ id: nextId++, time_zone: "UTC", created_at: new Date(), ...input }),
    save: async (user) => { saved = user; return user; },
  };
  const manager = {
    getRepository(entity) {
      if (entity === User) return userRepo;
      if (entity === UserTimeZoneVersion) return { save: async () => undefined };
      if (entity === RefreshToken) return { create: (record) => record, save: async () => { sessionCount += 1; } };
      throw new Error(`Unexpected repository ${entity.name}`);
    },
    query: async () => [{ now: new Date("2026-01-02T03:04:05Z") }],
  };
  const oldTransaction = appDataSource.transaction;
  appDataSource.transaction = async (work) => work(manager);
  return { saved: () => saved, sessions: () => sessionCount, restore: () => { appDataSource.transaction = oldTransaction; } };
}

const claims = (overrides = {}) => ({
  sub: randomUUID(), iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 300, email: `${randomUUID()}@gmail.com`, email_verified: true,
  given_name: "Google", family_name: "User", ...overrides,
});

test("Google first sign-in creates an account and returns the same HttpOnly cookie session", async () => {
  const payload = claims();
  const db = setup();
  verifier = async () => ({ getPayload: () => payload });
  try {
    const response = await fetch(`${apiOrigin}/auth/google`, {
      method: "POST", headers: { Origin: "http://localhost:3001", "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "mock-google-id-token" }),
    });
    assert.equal(response.status, 200);
    assert.equal(db.saved().google_id, payload.sub);
    assert.equal(db.saved().password_hash, null);
    assert.equal((await response.json()).user.email, payload.email);
    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    assert.ok(cookies.every((cookie) => /httponly/i.test(cookie)));
    assert.ok(cookies.some((cookie) => cookie.startsWith("productivity_access=")));
    assert.ok(cookies.some((cookie) => cookie.startsWith("productivity_refresh=")));
    assert.equal(db.sessions(), 1);
  } finally { db.restore(); }
});

test("Google returning account issues a session without creating another user", async () => {
  const payload = claims();
  const existing = { id: 42, google_id: payload.sub, email: payload.email, username: null, first_name: null, last_name: null, created_at: new Date() };
  const db = setup({ existing });
  verifier = async () => ({ getPayload: () => payload });
  try {
    const response = await fetch(`${apiOrigin}/auth/google`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "mock" }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).user.id, 42);
    assert.equal(db.saved(), null);
    assert.equal(db.sessions(), 1);
  } finally { db.restore(); }
});

test("invalid, expired, wrong-audience, and unverified Google claims are rejected", async (context) => {
  for (const [label, result] of [
    ["invalid token", async () => { throw new Error("invalid"); }],
    ["expired token", async () => { throw new Error("expired"); }],
    ["incorrect audience", async () => ({ getPayload: () => claims({ aud: "another-client" }) })],
    ["unverified email", async () => ({ getPayload: () => claims({ email_verified: false }) })],
  ]) {
    await context.test(label, async () => {
      const db = setup(); verifier = result;
      try {
        const response = await fetch(`${apiOrigin}/auth/google`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "mock" }) });
        assert.equal(response.status, 401);
        assert.equal(db.saved(), null);
        assert.equal(db.sessions(), 0);
      } finally { db.restore(); }
    });
  }
});

test("verified Google email securely links the existing password account and later signs in directly", async () => {
  const payload = claims();
  const passwordAccount = {
    id: 55, email: payload.email.toUpperCase(), username: "kept_username", password_hash: "existing-password-hash",
    first_name: "Existing", last_name: "Account", created_at: new Date(), google_id: null,
  };
  const db = setup({ emailOwner: passwordAccount });
  verifier = async () => ({ getPayload: () => payload });
  try {
    const response = await fetch(`${apiOrigin}/auth/google`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "mock" }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).user.id, 55);
    assert.equal(passwordAccount.google_id, payload.sub);
    assert.equal(passwordAccount.password_hash, "existing-password-hash");
    assert.equal(passwordAccount.username, "kept_username");
    assert.equal(passwordAccount.first_name, "Existing");
    assert.equal(db.sessions(), 1);

    const returning = await fetch(`${apiOrigin}/auth/google`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "mock" }) });
    assert.equal(returning.status, 200);
    assert.equal((await returning.json()).user.id, 55);
    assert.equal(db.sessions(), 2);
  } finally { db.restore(); }
});

test("Google identity cannot be linked when the email account already has a different Google identity", async () => {
  const payload = claims();
  const db = setup({ emailOwner: { id: 56, email: payload.email, google_id: "another-google-sub", password_hash: "existing-hash" } });
  verifier = async () => ({ getPayload: () => payload });
  try {
    const response = await fetch(`${apiOrigin}/auth/google`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ credential: "mock" }) });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "GOOGLE_ACCOUNT_CONFLICT");
    assert.equal(db.sessions(), 0);
  } finally { db.restore(); }
});
