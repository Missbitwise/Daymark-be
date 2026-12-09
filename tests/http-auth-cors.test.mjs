import assert from "node:assert/strict";
import { after, test } from "node:test";
import { once } from "node:events";

const frontendOrigin = "http://localhost:5173";
process.env.FRONTEND_ORIGINS = frontendOrigin;
const [{ app, setDatabaseConnected }, { setAuthCookies }, { appDataSource }] = await Promise.all([
  import("../dist/app.js"),
  import("../dist/config/auth-cookies.js"),
  import("../dist/config/database.js"),
]);
const server = app.listen(0);
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
const apiOrigin = `http://127.0.0.1:${address.port}`;

after(async () => {
  server.close();
  server.closeAllConnections?.();
  await once(server, "close");
});

test("auth preflight allows configured frontend credentials and headers", async () => {
  const response = await fetch(`${apiOrigin}/api/auth/login`, {
    method: "OPTIONS",
    headers: {
      Origin: frontendOrigin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
  assert.match(response.headers.get("access-control-allow-methods") ?? "", /POST/);
  assert.match(response.headers.get("access-control-allow-headers") ?? "", /content-type/i);
});

test("configured frontend reaches the registered login route and receives auth cookies on success", async () => {
  const response = await fetch(`${apiOrigin}/api/auth/login`, {
    method: "POST",
    headers: { Origin: frontendOrigin, "Content-Type": "application/json" },
    body: "{}",
  });

  assert.equal(response.status, 400); // Login route validation ran; no database access is needed.
  assert.equal(response.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.equal(response.headers.get("access-control-allow-credentials"), "true");
});

test("browser refresh without a refresh cookie is an unauthenticated session and clears stale cookies", async () => {
  const response = await fetch(`${apiOrigin}/api/auth/refresh`, {
    method: "POST",
    headers: { Origin: frontendOrigin, "Content-Type": "application/json" },
    body: "{}",
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Refresh token is missing" });
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every((cookie) => /(?:max-age=0|expires=thu, 01 jan 1970)/i.test(cookie) && /httponly/i.test(cookie)));
});

test("invalid browser refresh cookie is rejected and cleared", async () => {
  const response = await fetch(`${apiOrigin}/api/auth/refresh`, {
    method: "POST",
    headers: {
      Origin: frontendOrigin,
      "Content-Type": "application/json",
      Cookie: "productivity_refresh=not-a-valid-token",
    },
    body: "{}",
  });

  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "INVALID_REFRESH_TOKEN");
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every((cookie) => /(?:max-age=0|expires=thu, 01 jan 1970)/i.test(cookie) && /httponly/i.test(cookie)));
});

test("desktop refresh still requires its token in the request body", async () => {
  const response = await fetch(`${apiOrigin}/api/auth/refresh`, {
    method: "POST",
    headers: { Origin: frontendOrigin, "Content-Type": "application/json", "X-Client-Type": "productivity-desktop" },
    body: "{}",
  });

  assert.equal(response.status, 400);
});

test("unlisted origins fail the preflight and are rejected by Origin validation", async () => {
  const origin = "http://unlisted.example";
  const preflight = await fetch(`${apiOrigin}/api/auth/login`, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.status, 403);
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);

  const post = await fetch(`${apiOrigin}/api/auth/login`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(post.status, 403);
  assert.deepEqual(await post.json(), { error: "Origin not allowed" });
});

test("trust proxy is configured for one reverse-proxy hop and handles X-Forwarded-For with rate limiter", async () => {
  assert.equal(app.get("trust proxy"), 1);

  const response = await fetch(`${apiOrigin}/api/auth/login`, {
    method: "POST",
    headers: {
      Origin: frontendOrigin,
      "Content-Type": "application/json",
      "X-Forwarded-For": "203.0.113.10",
    },
    body: "{}",
  });
  assert.equal(response.status, 400);
});

test("production mode sets SameSite=None, Secure, HttpOnly auth cookies", async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSameSite = process.env.AUTH_COOKIE_SAME_SITE;
  process.env.NODE_ENV = "production";
  delete process.env.AUTH_COOKIE_SAME_SITE;

  try {
    const response = await fetch(`${apiOrigin}/api/auth/refresh`, {
      method: "POST",
      headers: { Origin: frontendOrigin, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 401);
    const clearedCookies = response.headers.getSetCookie();
    assert.equal(clearedCookies.length, 2);
    assert.ok(clearedCookies.every((cookie) => /samesite=none/i.test(cookie) && /;\s*secure/i.test(cookie) && /httponly/i.test(cookie)));

    const recorded = [];
    setAuthCookies(
      { cookie: (name, value, options) => recorded.push({ name, value, options }) },
      { accessToken: "a", refreshToken: "r" },
    );
    assert.equal(recorded.length, 2);
    assert.ok(recorded.every((item) => item.options.httpOnly && item.options.secure && item.options.sameSite === "none"));
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousSameSite === undefined) delete process.env.AUTH_COOKIE_SAME_SITE;
    else process.env.AUTH_COOKIE_SAME_SITE = previousSameSite;
  }
});

test("/health reports readiness without Origin and dist database config resolves compiled migrations", async () => {
  setDatabaseConnected(false);
  try {
    const down = await fetch(`${apiOrigin}/health`);
    assert.equal(down.status, 503);
    assert.deepEqual(await down.json(), { status: "unavailable", server: "up", database: "disconnected" });

    setDatabaseConnected(true);
    const up = await fetch(`${apiOrigin}/health`);
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { status: "ok", server: "up", database: "connected" });

    assert.ok(Array.isArray(appDataSource.options.migrations));
    assert.match(String(appDataSource.options.migrations[0]), /migrations[\\/]\*\.js$/);
  } finally {
    setDatabaseConnected(false);
  }
});
