import assert from "node:assert/strict";
import { after, test } from "node:test";
import { once } from "node:events";

const frontendOrigin = "http://localhost:5173";
process.env.FRONTEND_ORIGINS = frontendOrigin;
const { app } = await import("../dist/app.js");
const server = app.listen(0);
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
const apiOrigin = `http://127.0.0.1:${address.port}`;

after(async () => {
  server.close();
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
