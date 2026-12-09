import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import vm from "node:vm";

const repoRoot = path.resolve(import.meta.dirname, "..");
const desktopRoot = path.join(repoRoot, "desktop");
const backendConfigPath = path.join(desktopRoot, "dist", "backend-config.json");
const writeConfigScript = path.join(desktopRoot, "scripts", "write-backend-config.mjs");

const [
  {
    OWNER_EMAIL,
    PRODUCTION_BACKEND_ORIGIN,
    isOwnerEmail,
    resolveTargetOriginForLogin,
    resolveTargetOriginForRestoredSession,
    validateApiOrigin,
  },
  { BackendClient },
  { ReminderScheduler },
] = await Promise.all([
  import("../desktop/dist/services/environment.js"),
  import("../desktop/dist/services/backend-client.js"),
  import("../desktop/dist/services/reminder-scheduler.js"),
]);

function createFakeDom(initialIds) {
  const elements = new Map();
  class FakeClassList {
    constructor(initial = []) {
      this.set = new Set(initial);
    }
    add(...names) { for (const n of names) this.set.add(n); }
    remove(...names) { for (const n of names) this.set.delete(n); }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) { this.set.delete(name); return false; }
        this.set.add(name); return true;
      }
      if (force) this.set.add(name);
      else this.set.delete(name);
      return Boolean(force);
    }
    contains(name) { return this.set.has(name); }
  }
  function makeElement(classes = []) {
    const listeners = new Map();
    const el = {
      value: "",
      textContent: "",
      checked: false,
      disabled: false,
      classList: new FakeClassList(classes),
      children: [],
      attributes: new Map(),
      setAttribute(name, value) { this.attributes.set(name, String(value)); },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      addEventListener(type, fn) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      async dispatch(type, extra = {}) {
        const list = listeners.get(type) ?? [];
        for (const fn of list) {
          await fn({ preventDefault() {}, currentTarget: el, ...extra });
        }
      },
      querySelector(sel) {
        if (sel === "button[type=submit]") return makeElement();
        return null;
      },
    };
    return el;
  }
  for (const [id, classes] of Object.entries(initialIds)) {
    elements.set(id, makeElement(classes));
  }
  return {
    elements,
    document: {
      querySelector(selector) {
        if (selector.startsWith("#")) return elements.get(selector.slice(1)) ?? null;
        return null;
      },
      createElement() { return makeElement(); },
    },
  };
}

async function runRendererHarness(apiStub) {
  const appSource = await readFile(path.join(desktopRoot, "src", "renderer", "app.js"), "utf8");
  const { elements, document } = createFakeDom({
    message: ["message", "hidden"],
    "login-panel": ["panel", "hidden"],
    "login-form": ["form"],
    email: [],
    password: [],
    "account-panel": ["panel", "hidden"],
    "account-name": [],
    "account-email": [],
    "connected-backend": [],
    "owner-backend-section": ["owner-backend", "hidden"],
    "backend-url-form": ["backend-url-form"],
    "owner-api-origin": [],
    "apply-backend-button": ["secondary"],
    "reset-backend-button": ["secondary"],
    "logout-button": ["secondary"],
    "reminders-panel": ["panel", "hidden"],
    "reminder-list": ["reminder-list"],
    "empty-state": ["muted", "hidden"],
    "sync-button": ["secondary", "hidden"],
    "sound-name": ["muted"],
    "sound-button": ["secondary"],
    "test-notification-button": ["secondary"],
    "ring-duration": [],
    "snooze-duration": [],
    "launch-startup": [],
    "launch-startup-setting": ["check-row"],
    "launch-startup-msix-note": ["muted", "hidden"],
  });

  const context = {
    window: { productivityDesktop: apiStub },
    document,
    Intl,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  vm.runInNewContext(appSource, context);
  await new Promise((resolve) => setTimeout(resolve, 10));
  return elements;
}

after(() => {
  execFileSync(process.execPath, [writeConfigScript, "--development"], { cwd: desktopRoot });
});

test("write-backend-config defaults to https://daymark-be.onrender.com in both production and development modes", async () => {
  const env = { ...process.env };
  delete env.PRODUCTIVITY_BACKEND_URL;

  execFileSync(process.execPath, [writeConfigScript, "--production"], { cwd: desktopRoot, env });
  const prodConfig = JSON.parse(await readFile(backendConfigPath, "utf8"));
  assert.deepEqual(prodConfig, { apiOrigin: PRODUCTION_BACKEND_ORIGIN });

  execFileSync(process.execPath, [writeConfigScript, "--development"], { cwd: desktopRoot, env });
  const devConfig = JSON.parse(await readFile(backendConfigPath, "utf8"));
  assert.deepEqual(devConfig, { apiOrigin: PRODUCTION_BACKEND_ORIGIN });

  execFileSync(process.execPath, [writeConfigScript, "--development"], {
    cwd: desktopRoot,
    env: { ...env, PRODUCTIVITY_BACKEND_URL: "http://localhost:3000" },
  });
  const localOverrideConfig = JSON.parse(await readFile(backendConfigPath, "utf8"));
  assert.deepEqual(localOverrideConfig, { apiOrigin: "http://localhost:3000" });
});

test("login screen HTML has no backend URL field and hides owner backend settings by default", async () => {
  const html = await readFile(path.join(desktopRoot, "src", "renderer", "index.html"), "utf8");
  const loginSection = html.match(/<section id="login-panel"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.ok(loginSection.includes('id="email"'));
  assert.ok(loginSection.includes('id="password"'));
  assert.equal(loginSection.includes('id="api-origin"'), false);
  assert.equal(loginSection.includes('type="url"'), false);
  assert.ok(html.includes('id="owner-backend-section" class="owner-backend hidden"'));
  assert.equal(html.includes("Developer environment"), false);
  assert.equal(html.includes("Developer Settings"), false);
  assert.equal(html.includes("localhost"), false);
});

test("origin resolution isolates ordinary users and rejects cross-backend stored tokens", () => {
  assert.equal(isOwnerEmail(` ${OWNER_EMAIL.toUpperCase()} `), true);
  assert.equal(isOwnerEmail("user@example.com"), false);
  assert.equal(validateApiOrigin("https://dev.example.com/"), "https://dev.example.com");
  assert.throws(() => validateApiOrigin("http://example.com"));
  assert.throws(() => validateApiOrigin("https://dev.example.com/path"));

  const ordinary = resolveTargetOriginForLogin("user@example.com", "http://localhost:3000", PRODUCTION_BACKEND_ORIGIN);
  assert.deepEqual(ordinary, {
    apiOrigin: PRODUCTION_BACKEND_ORIGIN,
    clearOwnerOrigin: true,
  });

  const ownerDev = resolveTargetOriginForLogin(OWNER_EMAIL, "http://localhost:3000", PRODUCTION_BACKEND_ORIGIN);
  assert.deepEqual(ownerDev, {
    apiOrigin: "http://localhost:3000",
    clearOwnerOrigin: false,
  });

  const mixedToken = resolveTargetOriginForRestoredSession(
    OWNER_EMAIL,
    PRODUCTION_BACKEND_ORIGIN,
    "http://localhost:3000",
    PRODUCTION_BACKEND_ORIGIN,
  );
  assert.equal(mixedToken.valid, false);
  assert.equal(mixedToken.apiOrigin, "http://localhost:3000");

  const legacyProdToken = resolveTargetOriginForRestoredSession(
    "user@example.com",
    undefined,
    null,
    PRODUCTION_BACKEND_ORIGIN,
  );
  assert.equal(legacyProdToken.valid, true);
  assert.equal(legacyProdToken.apiOrigin, PRODUCTION_BACKEND_ORIGIN);
});

test("renderer hides Backend URL for ordinary users and exposes owner-only Backend URL setting after login", async () => {
  let activeUser = null;
  let activeOrigin = PRODUCTION_BACKEND_ORIGIN;
  const setOriginCalls = [];

  const apiStub = {
    async getState() {
      const owner = isOwnerEmail(activeUser?.email);
      return {
        user: activeUser,
        settings: {
          apiOrigin: owner ? activeOrigin : PRODUCTION_BACKEND_ORIGIN,
          soundFilePath: null,
          ringingDurationSeconds: 60,
          launchAtStartup: false,
          snoozeMinutes: 5,
        },
        isMsixPackage: false,
        canConfigureBackend: owner,
      };
    },
    async login(email) {
      activeUser = { id: 1, email, first_name: "Test", last_name: null };
      return activeUser;
    },
    async logout() { activeUser = null; },
    async syncReminders() { return []; },
    async setApiOrigin(nextOrigin) {
      setOriginCalls.push(nextOrigin);
      activeUser = null;
      activeOrigin = nextOrigin;
      return this.getState();
    },
    onRemindersUpdated() { return () => {}; },
    onSessionExpired() { return () => {}; },
  };

  const elements = await runRendererHarness(apiStub);
  assert.equal(elements.get("login-panel").classList.contains("hidden"), false);
  assert.equal(elements.get("owner-backend-section").classList.contains("hidden"), true);

  elements.get("email").value = "ordinary@example.com";
  elements.get("password").value = "secret123";
  await elements.get("login-form").dispatch("submit");

  assert.equal(elements.get("account-panel").classList.contains("hidden"), false);
  assert.equal(elements.get("owner-backend-section").classList.contains("hidden"), true);
  assert.equal(elements.get("connected-backend").textContent, "");
  assert.equal(elements.get("owner-api-origin").value, "");

  await elements.get("logout-button").dispatch("click");
  elements.get("email").value = OWNER_EMAIL;
  elements.get("password").value = "secret123";
  await elements.get("login-form").dispatch("submit");

  assert.equal(elements.get("owner-backend-section").classList.contains("hidden"), false);
  assert.equal(elements.get("connected-backend").textContent, PRODUCTION_BACKEND_ORIGIN);
  assert.equal(elements.get("owner-api-origin").value, PRODUCTION_BACKEND_ORIGIN);
  assert.equal(elements.get("reset-backend-button").disabled, true);

  elements.get("owner-api-origin").value = "http://localhost:3000";
  await elements.get("backend-url-form").dispatch("submit");

  assert.deepEqual(setOriginCalls, ["http://localhost:3000"]);
  assert.equal(elements.get("login-panel").classList.contains("hidden"), false);
  assert.equal(elements.get("owner-backend-section").classList.contains("hidden"), true);

  elements.get("email").value = OWNER_EMAIL;
  elements.get("password").value = "secret123";
  await elements.get("login-form").dispatch("submit");
  assert.equal(elements.get("connected-backend").textContent, "http://localhost:3000");
  assert.equal(elements.get("owner-api-origin").value, "http://localhost:3000");
  assert.equal(elements.get("reset-backend-button").disabled, false);

  await elements.get("reset-backend-button").dispatch("click");
  assert.deepEqual(setOriginCalls, ["http://localhost:3000", PRODUCTION_BACKEND_ORIGIN]);
  assert.equal(elements.get("login-panel").classList.contains("hidden"), false);
});

test("switching BackendClient backends clears previous tokens and syncs against the new backend", async () => {
  const createBackendServer = (tokenPrefix, reminderTitle) => {
    const authHeadersSeen = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/api/auth/login" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          accessToken: `${tokenPrefix}-access`,
          refreshToken: `${tokenPrefix}-refresh`,
          user: { id: 1, email: OWNER_EMAIL, first_name: "Urmi", last_name: null },
        }));
        return;
      }
      if (req.url === "/api/auth/logout" && req.method === "POST") {
        authHeadersSeen.push(req.headers.authorization);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/api/reminders" && req.method === "GET") {
        authHeadersSeen.push(req.headers.authorization);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([
          { id: 1, user_id: 1, title: reminderTitle, task_id: null, scheduled_at: new Date(Date.now() + 60_000).toISOString(), status: "scheduled" },
        ]));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    return { server, authHeadersSeen };
  };

  const prod = createBackendServer("prod", "Production reminder");
  const dev = createBackendServer("dev", "Development reminder");
  await Promise.all([
    new Promise((resolve) => prod.server.listen(0, "127.0.0.1", resolve)),
    new Promise((resolve) => dev.server.listen(0, "127.0.0.1", resolve)),
  ]);
  const prodOrigin = `http://127.0.0.1:${prod.server.address().port}`;
  const devOrigin = `http://127.0.0.1:${dev.server.address().port}`;

  try {
    let secrets = null;
    const client = new BackendClient(
      prodOrigin,
      async () => secrets,
      async (v) => { secrets = v; },
      async () => { secrets = null; },
    );

    await client.login(OWNER_EMAIL, "pw");
    assert.equal(client.getStoredAuthOrigin(), prodOrigin);
    assert.equal((await client.listReminders())[0].title, "Production reminder");

    await client.logout();
    assert.equal(secrets, null);
    assert.equal(client.getUser(), null);
    client.setApiOrigin(devOrigin);
    await assert.rejects(() => client.listReminders(), /Please sign in/);

    await client.login(OWNER_EMAIL, "pw");
    assert.equal(client.getStoredAuthOrigin(), devOrigin);
    const scheduler = new ReminderScheduler(
      client,
      {
        retainReminderIds: async () => {},
        getActiveSound: () => null,
        setActiveSound: async () => {},
        isHandled: () => false,
        markHandled: async () => {},
        getSnoozedUntil: () => undefined,
        snooze: async () => {},
        clearSnooze: async () => {},
        getDeliveryMode: () => "notification",
        getSettings: () => ({ ringingDurationSeconds: 60, snoozeMinutes: 5 }),
      },
      async () => false,
    );
    const synced = await scheduler.syncNow();
    assert.equal(synced[0].title, "Development reminder");
    assert.ok(prod.authHeadersSeen.every((h) => h === "Bearer prod-access"));
    assert.ok(dev.authHeadersSeen.every((h) => h === "Bearer dev-access"));
  } finally {
    prod.server.close();
    dev.server.close();
  }
});
