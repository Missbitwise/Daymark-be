import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import jwt from "jsonwebtoken";

process.env.JWT_ACCESS_SECRET = "reminder-sync-test-access-secret-at-least-32-chars";
process.env.JWT_REFRESH_SECRET = "reminder-sync-test-refresh-secret-at-least-32-chars";
process.env.FRONTEND_ORIGINS = "http://localhost:3001";

const [{ app }, { appDataSource }, { Reminder }, { BackendClient }, { ReminderScheduler }] = await Promise.all([
  import("../dist/app.js"),
  import("../dist/config/database.js"),
  import("../dist/entities/Reminder.js"),
  import("../desktop/dist/services/backend-client.js"),
  import("../desktop/dist/services/reminder-scheduler.js"),
]);

function createMemoryStore() {
  const deliveryModes = new Map();
  const handled = new Map();
  const snoozed = new Map();
  let activeSound = null;
  return {
    async retainReminderIds(ids) {
      for (const id of deliveryModes.keys()) if (!ids.has(id)) deliveryModes.delete(id);
    },
    getActiveSound: () => (activeSound ? { ...activeSound } : null),
    async setActiveSound(reminder) { activeSound = reminder ? { ...reminder } : null; },
    isHandled: (key) => handled.has(key),
    async markHandled(key) { handled.set(key, Date.now()); snoozed.delete(key); },
    getSnoozedUntil: (key) => snoozed.get(key),
    async snooze(key, until) { snoozed.set(key, until); activeSound = null; },
    async clearSnooze(key) { snoozed.delete(key); },
    getDeliveryMode: (id) => deliveryModes.get(id) ?? "notification",
    setDeliveryMode(id, mode) { deliveryModes.set(id, mode); },
    getSettings: () => ({ ringingDurationSeconds: 60, snoozeMinutes: 5 }),
  };
}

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

test("frontend reminder creation payload saves and syncs through BackendClient and ReminderScheduler", async () => {
  const savedReminders = [];
  let nextId = 1;
  const userId = 70;
  const accessToken = jwt.sign({}, process.env.JWT_ACCESS_SECRET, {
    algorithm: "HS256",
    subject: String(userId),
    expiresIn: "15m",
  });

  const reminderRepo = {
    create: (data) => ({ ...data }),
    save: async (record) => {
      const stored = {
        id: nextId++,
        ...record,
        created_at: new Date(),
        updated_at: new Date(),
      };
      savedReminders.push(stored);
      return stored;
    },
    find: async ({ where }) => savedReminders
      .filter((item) => item.user_id === where.user_id)
      .sort((a, b) => a.scheduled_at.getTime() - b.scheduled_at.getTime() || a.id - b.id),
  };

  const originalGetRepo = appDataSource.getRepository;
  const originalTransaction = appDataSource.transaction;
  appDataSource.getRepository = (entity) => {
    if (entity === Reminder) return reminderRepo;
    throw new Error(`Unexpected repository ${entity.name}`);
  };
  appDataSource.transaction = async (operation) => operation({ getRepository: appDataSource.getRepository });

  try {
    const futureIso = new Date(Date.now() + 60 * 60_000).toISOString();
    const createResponse = await fetch(`${apiOrigin}/api/reminders`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:3001",
        Cookie: `productivity_access=${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Take medication", scheduled_at: futureIso }),
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    assert.equal(created.title, "Take medication");
    assert.equal(created.user_id, userId);
    assert.equal(created.status, "scheduled");

    const client = new BackendClient(
      apiOrigin,
      async () => JSON.stringify({
        accessToken,
        refreshToken: "unused-refresh-token",
        user: { id: userId, email: "urmi@example.test", first_name: "Urmi", last_name: null },
      }),
      async () => undefined,
      async () => undefined,
    );
    await client.restore();

    const store = createMemoryStore();
    const scheduler = new ReminderScheduler(client, store, async () => false);
    const [firstSync, secondSync] = await Promise.all([scheduler.syncNow(), scheduler.syncNow()]);

    assert.equal(firstSync.length, 1);
    assert.equal(secondSync.length, 1);
    assert.equal(firstSync[0].id, created.id);
    assert.equal(firstSync[0].title, "Take medication");
    assert.equal(firstSync[0].delivery_mode, "notification");
  } finally {
    appDataSource.getRepository = originalGetRepo;
    appDataSource.transaction = originalTransaction;
  }
});

test("ReminderScheduler.syncNow rejects and notifies session expiration when unauthenticated", async () => {
  let expiredCalled = 0;
  const client = new BackendClient(
    apiOrigin,
    async () => null,
    async () => undefined,
    async () => undefined,
  );
  const scheduler = new ReminderScheduler(client, createMemoryStore(), async () => false);
  scheduler.setSyncHandlers(() => undefined, () => { expiredCalled += 1; });

  await assert.rejects(() => scheduler.syncNow(), /Please sign in to synchronize reminders/);
  assert.equal(expiredCalled, 1);
});

test("BackendClient.refresh preserves stored session on 429/5xx and clears it only on 401", async () => {
  let cleared = 0;
  let stored = JSON.stringify({
    accessToken: "expired-access",
    refreshToken: "valid-refresh",
    user: { id: 70, email: "urmi@example.test", first_name: "Urmi", last_name: null },
  });

  const originalFetch = globalThis.fetch;
  let refreshStatus = 429;
  globalThis.fetch = async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname === "/api/reminders") {
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    }
    if (pathname === "/api/auth/refresh") {
      return new Response(JSON.stringify({ error: "Rate limited" }), { status: refreshStatus });
    }
    throw new Error(`Unexpected fetch ${pathname}`);
  };

  try {
    const client = new BackendClient(
      apiOrigin,
      async () => stored,
      async (value) => { stored = value; },
      async () => { cleared += 1; stored = null; },
    );
    await client.restore();

    await assert.rejects(() => client.listReminders(), /Rate limited/);
    assert.ok(client.getUser(), "Transient 429 during refresh must not log the desktop user out");
    assert.equal(cleared, 0);

    refreshStatus = 401;
    await assert.rejects(() => client.listReminders(), /Your session expired/);
    assert.equal(client.getUser(), null);
    assert.equal(cleared, 1);
    assert.equal(stored, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ReminderScheduler passes title to sound reminders and notifies due reminders concurrently", async () => {
  const now = Date.now();
  const reminders = [
    { id: 10, user_id: 70, title: "Morning pills", task_id: null, scheduled_at: new Date(now - 60_000).toISOString(), status: "scheduled" },
    { id: 11, user_id: 70, title: "Stand up", task_id: null, scheduled_at: new Date(now - 30_000).toISOString(), status: "scheduled" },
    { id: 12, user_id: 70, title: "Ring alarm", task_id: null, scheduled_at: new Date(now - 10_000).toISOString(), status: "scheduled" },
  ];
  const markedSent = [];
  const store = createMemoryStore();
  store.setDeliveryMode(12, "sound");

  let activeNotifications = 0;
  let maxConcurrent = 0;
  let dueSound = null;
  const scheduler = new ReminderScheduler(
    {
      getUser: () => ({ id: 70, email: "urmi@example.test", first_name: "Urmi", last_name: null }),
      listReminders: async () => reminders,
      markSent: async (id) => { markedSent.push(id); },
    },
    store,
    async () => {
      activeNotifications += 1;
      maxConcurrent = Math.max(maxConcurrent, activeNotifications);
      await new Promise((resolve) => setTimeout(resolve, 25));
      activeNotifications -= 1;
      return true;
    },
  );
  scheduler.setSoundHandlers((active) => { dueSound = active; }, () => undefined);

  try {
    const synced = await scheduler.syncNow();
    assert.equal(synced.length, 3);
    assert.equal(maxConcurrent, 2);
    assert.deepEqual(markedSent.sort((a, b) => a - b), [10, 11]);
    assert.equal(dueSound?.reminderId, 12);
    assert.equal(dueSound?.title, "Ring alarm");
  } finally {
    scheduler.stop();
  }
});

test("rate limiter allows normal web and desktop polling without 429", async () => {
  const responses = await Promise.all(
    Array.from({ length: 120 }, () => fetch(`${apiOrigin}/api/reminders`)),
  );
  assert.ok(responses.every((response) => response.status === 401));
});
