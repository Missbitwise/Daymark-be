import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, shell, Tray, type OpenDialogOptions } from "electron";
import { readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ActiveSoundReminder,
  DeliveryMode,
  DesktopEnvironment,
  DesktopReminder,
  DesktopRendererState,
  DesktopSettings,
} from "./shared.js";
import { BackendClient, validateApiOrigin, type ApiReminder } from "./services/backend-client.js";
import {
  isOwnerEmail,
  PRODUCTION_BACKEND_ORIGIN,
  resolveDevelopmentOrigin,
  resolveTargetForLogin,
  resolveTargetForRestoredSession,
} from "./services/environment.js";
import { LocalStore } from "./services/local-store.js";
import { ReminderScheduler } from "./services/reminder-scheduler.js";

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
const isMsixPackage = process.platform === "win32" && process.windowsStore;
const notificationAppUserModelId = isMsixPackage
  ? undefined
  : app.isPackaged ? "com.productivity.reminders" : process.execPath;
const toastActivatorClsid = "{DCC4B67A-1EAD-4E8F-9B81-24A00EAE5A30}";
if (process.platform === "win32") {
  if (!isMsixPackage) app.setAppUserModelId(notificationAppUserModelId!);
  app.setToastActivatorCLSID(toastActivatorClsid);
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

interface BuildBackendConfig {
  productionOrigin: string;
  configuredDevelopmentOrigin: string | null;
}

function getBuildBackendConfig(): BuildBackendConfig {
  const configPath = path.join(app.getAppPath(), "dist", "backend-config.json");
  const envDevOrigin = process.env.PRODUCTIVITY_DEV_BACKEND_URL?.trim();
  const validatedEnvDevOrigin = envDevOrigin ? validateApiOrigin(envDevOrigin) : null;
  try {
    const config: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    if (typeof config !== "object" || config === null || typeof (config as { apiOrigin?: unknown }).apiOrigin !== "string") {
      throw new Error("The packaged backend configuration is invalid");
    }
    const rawConfig = config as { apiOrigin: string; developmentApiOrigin?: unknown };
    const productionOrigin = validateApiOrigin(rawConfig.apiOrigin);
    const buildDevOrigin = typeof rawConfig.developmentApiOrigin === "string" && rawConfig.developmentApiOrigin.trim()
      ? validateApiOrigin(rawConfig.developmentApiOrigin)
      : null;
    return {
      productionOrigin,
      configuredDevelopmentOrigin: validatedEnvDevOrigin ?? buildDevOrigin,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!app.isPackaged && code === "ENOENT") {
      return {
        productionOrigin: PRODUCTION_BACKEND_ORIGIN,
        configuredDevelopmentOrigin: validatedEnvDevOrigin ?? "http://localhost:3000",
      };
    }
    if (code === "ENOENT") {
      throw new Error(`Packaged backend configuration is missing at ${configPath}`);
    }
    throw new Error(
      `Unable to load packaged backend configuration: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
}

function resolveStartupBackendConfig(): BuildBackendConfig {
  try {
    return getBuildBackendConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown backend configuration error";
    dialog.showErrorBox("Productivity Reminders failed to start", message);
    app.exit(1);
    throw error;
  }
}

const buildBackendConfig = resolveStartupBackendConfig();
const store = new LocalStore(buildBackendConfig.productionOrigin);
const backend = new BackendClient(
  buildBackendConfig.productionOrigin,
  () => store.loadSecrets(),
  (value) => store.saveSecrets(value),
  () => store.clearSecrets(),
);
function showNormalNotification(reminder: ApiReminder): Promise<boolean> {
  if (!Notification.isSupported()) return Promise.resolve(false);
  const body = reminder.title || "A scheduled reminder is due.";
  return new Promise((resolve) => {
    let settled = false;
    const finish = (shown: boolean) => {
      if (settled) return;
      settled = true;
      resolve(shown);
    };
    try {
      const notification = new Notification({ title: "Productivity reminder", body, silent: false });
      notification.once("show", () => finish(true));
      notification.once("failed", (_event, error) => {
        console.error("Windows reminder notification failed:", error);
        finish(false);
      });
      notification.show();
      setTimeout(() => finish(false), 4_000).unref();
    } catch (error) {
      console.error("Windows reminder notification could not be created:", error);
      finish(false);
    }
  });
}

const scheduler = new ReminderScheduler(backend, store, showNormalNotification);
let mainWindow: BrowserWindow | null = null;
let soundWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let soundCloseAllowed = false;

const appRoot = app.getAppPath();
const preloadPath = path.join(appRoot, "dist", "preload.cjs");
const rendererRoot = path.join(appRoot, "src", "renderer");

function createMainWindow(show = true): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (show) {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }

  mainWindow = new BrowserWindow({
    width: 820,
    height: 700,
    minWidth: 620,
    minHeight: 560,
    show,
    title: "Productivity Reminders",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void mainWindow.loadFile(path.join(rendererRoot, "index.html"));
  mainWindow.on("minimize", () => {
    mainWindow?.hide();
  });
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

function closeSoundWindow(): void {
  if (soundWindow && !soundWindow.isDestroyed()) {
    soundCloseAllowed = true;
    soundWindow.close();
    soundCloseAllowed = false;
  }
  soundWindow = null;
}

function showSoundWindow(_reminder: ActiveSoundReminder): void {
  if (soundWindow && !soundWindow.isDestroyed()) {
    soundWindow.show();
    soundWindow.focus();
    return;
  }

  soundWindow = new BrowserWindow({
    width: 370,
    height: 260,
    minWidth: 370,
    maxWidth: 370,
    minHeight: 260,
    maxHeight: 260,
    resizable: false,
    alwaysOnTop: true,
    show: false,
    title: "Reminder",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  soundWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  soundWindow.on("close", (event) => {
    if (!soundCloseAllowed) event.preventDefault();
  });
  soundWindow.on("closed", () => { soundWindow = null; });
  soundWindow.once("ready-to-show", () => soundWindow?.show());
  void soundWindow.loadFile(path.join(rendererRoot, "reminder.html"));
}

function createTray(): void {
  if (tray && !tray.isDestroyed()) {
    tray.setContextMenu(buildTrayMenu());
    return;
  }
  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="8" fill="#5b6cff"/><path d="M16 7a7 7 0 0 0-7 7v5l-2 3h18l-2-3v-5a7 7 0 0 0-7-7zm-3 17a3 3 0 0 0 6 0" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  tray = new Tray(nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(iconSvg).toString("base64")}`));
  tray.setToolTip("Productivity Reminders");
  tray.setContextMenu(buildTrayMenu());
  tray.on("click", () => createMainWindow(true));
  tray.on("double-click", () => createMainWindow(true));
}

async function registerWindowsNotificationShortcut(): Promise<void> {
  // MSIX registers the application identity and Start Menu entry from its manifest.
  if (process.platform !== "win32" || isMsixPackage) return;

  const programsDirectory = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  await mkdir(programsDirectory, { recursive: true });
  const shortcutPath = path.join(programsDirectory, "Productivity Reminders.lnk");
  const created = shell.writeShortcutLink(shortcutPath, "create", {
    target: process.execPath,
    args: `"${app.getAppPath()}"`,
    description: "Productivity desktop reminders",
    icon: process.execPath,
    iconIndex: 0,
    appUserModelId: notificationAppUserModelId,
    toastActivatorClsid,
  });
  if (!created) console.error("Could not register the Productivity Reminders Start Menu shortcut for Windows notifications");
}

function buildTrayMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    { label: "Open Productivity Reminders", click: () => createMainWindow(true) },
    { type: "separator" },
    ...(!isMsixPackage ? [
      {
        label: "Launch at Windows startup",
        type: "checkbox" as const,
        checked: store.getSettings().launchAtStartup,
        click: (item: Electron.MenuItem) => setLaunchAtStartup(item.checked),
      },
      { type: "separator" as const },
    ] : []),
    { label: "Quit", click: () => { isQuitting = true; app.quit(); } },
  ]);
}

async function setLaunchAtStartup(enabled: boolean): Promise<void> {
  if (isMsixPackage) throw new Error("Manage Productivity Companion startup in Windows Settings under Apps > Startup.");
  await store.updateSettings({ launchAtStartup: enabled });
  app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: [app.getAppPath()] });
  createTray();
}

function currentDevelopmentOrigin(): string | null {
  return resolveDevelopmentOrigin(
    buildBackendConfig.configuredDevelopmentOrigin,
    store.getOwnerDevApiOrigin(),
  );
}

function buildSanitizedSettings(): DesktopSettings {
  const settings = store.getSettings();
  if (!isOwnerEmail(backend.getUser()?.email)) {
    settings.apiOrigin = buildBackendConfig.productionOrigin;
  }
  return settings;
}

function buildRendererState(): DesktopRendererState {
  const user = backend.getUser();
  const owner = isOwnerEmail(user?.email);
  return {
    user,
    settings: buildSanitizedSettings(),
    isMsixPackage,
    developerEnvironment: owner
      ? {
          current: store.getOwnerEnvironment(),
          developmentOrigin: currentDevelopmentOrigin(),
        }
      : null,
  };
}

function registerIpc(): void {
  ipcMain.handle("desktop:get-state", () => buildRendererState());
  ipcMain.handle("desktop:set-environment", async (_event, environment: unknown, developmentOrigin: unknown) => {
    const currentUser = backend.getUser();
    if (!currentUser || !isOwnerEmail(currentUser.email)) {
      throw new Error("Only the product owner can switch environments");
    }
    if (environment !== "production" && environment !== "development") {
      throw new Error("Invalid environment selection");
    }

    const nextEnvironment: DesktopEnvironment = environment;
    let nextDevOrigin: string | undefined;
    let targetOrigin = buildBackendConfig.productionOrigin;
    if (nextEnvironment === "development") {
      const candidateOrigin = typeof developmentOrigin === "string"
        ? developmentOrigin.trim()
        : currentDevelopmentOrigin() ?? "";
      if (!candidateOrigin) {
        throw new Error("Enter a development backend URL");
      }
      nextDevOrigin = validateApiOrigin(candidateOrigin);
      targetOrigin = nextDevOrigin;
    }

    scheduler.stop();
    try {
      await backend.logout();
    } catch {
      // Best-effort server logout against the previous backend; local secrets are cleared in finally.
    }
    await store.clearAccountSessionData();
    await store.setOwnerEnvironment(nextEnvironment, nextDevOrigin);
    await store.setActiveApiOrigin(targetOrigin);
    backend.setApiOrigin(targetOrigin);
    return buildRendererState();
  });
  ipcMain.handle("desktop:login", async (_event, email: unknown, password: unknown) => {
    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      throw new Error("Email and password are required");
    }
    const trimmedEmail = email.trim();
    const target = resolveTargetForLogin(
      trimmedEmail,
      store.getOwnerEnvironment(),
      buildBackendConfig.productionOrigin,
      currentDevelopmentOrigin(),
    );
    if (target.resetOwnerEnvironment) {
      await store.setOwnerEnvironment("production");
    }
    backend.setApiOrigin(target.apiOrigin);
    const user = await backend.login(trimmedEmail, password);
    await store.setActiveApiOrigin(target.apiOrigin);
    await store.useAccount(user.id, target.apiOrigin);
    scheduler.start();
    return user;
  });
  ipcMain.handle("desktop:logout", async () => {
    scheduler.stop();
    try {
      await backend.logout();
    } finally {
      await store.setActiveApiOrigin(buildBackendConfig.productionOrigin);
      backend.setApiOrigin(buildBackendConfig.productionOrigin);
    }
  });
  ipcMain.handle("desktop:sync-reminders", async () => scheduler.syncNow());
  ipcMain.handle("desktop:set-delivery-mode", async (_event, id: unknown, mode: unknown) => {
    if (!Number.isSafeInteger(id) || (mode !== "notification" && mode !== "sound")) throw new Error("Invalid reminder delivery setting");
    await store.setDeliveryMode(id as number, mode as DeliveryMode);
  });
  ipcMain.handle("desktop:get-settings", () => buildSanitizedSettings());
  ipcMain.handle("desktop:test-notification", async () => {
    if (!Notification.isSupported()) throw new Error("Windows notifications are not supported on this system");
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      const notification = new Notification({
        title: "Productivity notification test",
        body: "Windows desktop notifications are working.",
        silent: true,
      });
      notification.once("show", () => finish());
      notification.once("failed", (_event, error) => finish(new Error(error)));
      notification.show();
      setTimeout(() => finish(new Error("Windows did not confirm the test notification")), 10_000).unref();
    });
  });
  ipcMain.handle("desktop:update-settings", async (_event, input: unknown) => {
    if (typeof input !== "object" || input === null) throw new Error("Invalid settings");
    const settings = input as Partial<DesktopSettings>;
    const update: Partial<DesktopSettings> = {};
    if (settings.ringingDurationSeconds !== undefined) {
      if (!Number.isInteger(settings.ringingDurationSeconds) || settings.ringingDurationSeconds < 5 || settings.ringingDurationSeconds > 600) {
        throw new Error("Ringing duration must be between 5 and 600 seconds");
      }
      update.ringingDurationSeconds = settings.ringingDurationSeconds;
    }
    if (settings.snoozeMinutes !== undefined) {
      if (!Number.isInteger(settings.snoozeMinutes) || settings.snoozeMinutes < 1 || settings.snoozeMinutes > 60) {
        throw new Error("Snooze duration must be between 1 and 60 minutes");
      }
      update.snoozeMinutes = settings.snoozeMinutes;
    }
    return store.updateSettings(update);
  });
  ipcMain.handle("desktop:choose-sound", async () => {
    const options: OpenDialogOptions = {
      title: "Choose reminder sound",
      properties: ["openFile"],
      filters: [{ name: "Audio", extensions: ["mp3", "wav", "ogg", "m4a"] }],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const soundFilePath = result.filePaths[0];
    await store.updateSettings({ soundFilePath });
    return path.basename(soundFilePath);
  });
  ipcMain.handle("desktop:set-startup", async (_event, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("Invalid startup setting");
    await setLaunchAtStartup(enabled);
  });
  ipcMain.handle("desktop:get-active-reminder", () => store.getActiveSound());
  ipcMain.handle("desktop:get-sound-data", async () => {
    const soundPath = store.getSettings().soundFilePath;
    if (!soundPath) return null;
    const data = await readFile(soundPath);
    if (data.byteLength > 15 * 1024 * 1024) throw new Error("Choose an audio file smaller than 15 MB");
    const extension = path.extname(soundPath).toLowerCase();
    const mime = ({ ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4" } as Record<string, string>)[extension];
    if (!mime) throw new Error("Unsupported audio format");
    return `data:${mime};base64,${data.toString("base64")}`;
  });
  ipcMain.handle("desktop:dismiss-reminder", async () => {
    await scheduler.dismissActiveSound();
    closeSoundWindow();
  });
  ipcMain.handle("desktop:snooze-reminder", async () => {
    await scheduler.snoozeActiveSound();
    closeSoundWindow();
  });
  ipcMain.handle("desktop:open-main-window", () => createMainWindow(true));
}

scheduler.setSoundHandlers(showSoundWindow, closeSoundWindow);
scheduler.setSyncHandlers(
  (reminders: DesktopReminder[]) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:reminders-updated", reminders);
  },
  () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:session-expired");
  },
);

app.on("second-instance", () => createMainWindow(true));
app.on("window-all-closed", () => { /* Tray companion stays active until Quit is selected. */ });
app.on("before-quit", () => {
  isQuitting = true;
  scheduler.stop();
});

void app.whenReady().then(async () => {
  await store.load();
  await backend.restore();
  const restoredUser = backend.getUser();
  if (restoredUser) {
    const target = resolveTargetForRestoredSession(
      restoredUser.email,
      backend.getStoredAuthOrigin(),
      store.getOwnerEnvironment(),
      buildBackendConfig.productionOrigin,
      currentDevelopmentOrigin(),
    );
    if (target.resetOwnerEnvironment) {
      await store.setOwnerEnvironment("production");
    }
    if (!target.valid) {
      await backend.clearSession();
      await store.clearAccountSessionData();
      await store.setActiveApiOrigin(buildBackendConfig.productionOrigin);
      backend.setApiOrigin(buildBackendConfig.productionOrigin);
    } else {
      await store.setActiveApiOrigin(target.apiOrigin);
      backend.setApiOrigin(target.apiOrigin);
      await store.useAccount(restoredUser.id, target.apiOrigin);
    }
  } else {
    await store.setActiveApiOrigin(buildBackendConfig.productionOrigin);
    backend.setApiOrigin(buildBackendConfig.productionOrigin);
  }
  registerIpc();
  await registerWindowsNotificationShortcut();
  createTray();
  createMainWindow(true);
  if (backend.getUser()) scheduler.start();
  app.on("activate", () => createMainWindow(true));
}).catch((error: unknown) => {
  dialog.showErrorBox("Productivity Reminders failed to start", error instanceof Error ? error.message : "Unknown startup error");
  app.quit();
});

