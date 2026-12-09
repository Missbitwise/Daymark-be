import { contextBridge, ipcRenderer } from "electron";
import type { DesktopApi } from "./shared.js";

const desktopApi: DesktopApi = {
  getState: () => ipcRenderer.invoke("desktop:get-state"),
  setEnvironment: (environment, developmentOrigin) =>
    ipcRenderer.invoke("desktop:set-environment", environment, developmentOrigin),
  login: (email, password) => ipcRenderer.invoke("desktop:login", email, password),
  logout: () => ipcRenderer.invoke("desktop:logout"),
  syncReminders: () => ipcRenderer.invoke("desktop:sync-reminders"),
  setDeliveryMode: (reminderId, mode) => ipcRenderer.invoke("desktop:set-delivery-mode", reminderId, mode),
  getSettings: () => ipcRenderer.invoke("desktop:get-settings"),
  testNotification: () => ipcRenderer.invoke("desktop:test-notification"),
  updateSettings: (settings) => ipcRenderer.invoke("desktop:update-settings", settings),
  chooseSoundFile: () => ipcRenderer.invoke("desktop:choose-sound"),
  setLaunchAtStartup: (enabled) => ipcRenderer.invoke("desktop:set-startup", enabled),
  getActiveReminder: () => ipcRenderer.invoke("desktop:get-active-reminder"),
  getSoundData: () => ipcRenderer.invoke("desktop:get-sound-data"),
  dismissReminder: () => ipcRenderer.invoke("desktop:dismiss-reminder"),
  snoozeReminder: () => ipcRenderer.invoke("desktop:snooze-reminder"),
  openMainWindow: () => ipcRenderer.invoke("desktop:open-main-window"),
  onRemindersUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, reminders: Parameters<typeof listener>[0]) => listener(reminders);
    ipcRenderer.on("desktop:reminders-updated", handler);
    return () => ipcRenderer.removeListener("desktop:reminders-updated", handler);
  },
  onSessionExpired: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("desktop:session-expired", handler);
    return () => ipcRenderer.removeListener("desktop:session-expired", handler);
  },
};

contextBridge.exposeInMainWorld("productivityDesktop", desktopApi);
