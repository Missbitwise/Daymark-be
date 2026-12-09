export type DeliveryMode = "notification" | "sound";
export type ReminderStatus = "scheduled" | "sent" | "cancelled";
export type DesktopEnvironment = "production" | "development";

export interface DeveloperEnvironmentState {
  current: DesktopEnvironment;
  developmentOrigin: string | null;
}

export interface DesktopRendererState {
  user: PublicDesktopUser | null;
  settings: DesktopSettings;
  isMsixPackage: boolean;
  developerEnvironment: DeveloperEnvironmentState | null;
}

export interface DesktopReminder {
  id: number;
  title?: string;
  task_id: number | null;
  scheduled_at: string;
  status: ReminderStatus;
  delivery_mode: DeliveryMode;
}

export interface PublicDesktopUser {
  id: number;
  email: string;
  first_name: string | null;
  last_name: string | null;
}

export interface DesktopSettings {
  apiOrigin: string;
  soundFilePath: string | null;
  ringingDurationSeconds: number;
  launchAtStartup: boolean;
  snoozeMinutes: number;
}

export interface ActiveSoundReminder {
  reminderId: number;
  title?: string;
  scheduledAt: string;
  taskId: number | null;
  startedAt: number;
}

export interface DesktopApi {
  getState(): Promise<DesktopRendererState>;
  setEnvironment(environment: DesktopEnvironment, developmentOrigin?: string): Promise<DesktopRendererState>;
  login(email: string, password: string): Promise<PublicDesktopUser>;
  logout(): Promise<void>;
  syncReminders(): Promise<DesktopReminder[]>;
  setDeliveryMode(reminderId: number, mode: DeliveryMode): Promise<void>;
  getSettings(): Promise<DesktopSettings>;
  testNotification(): Promise<void>;
  updateSettings(settings: Pick<DesktopSettings, "ringingDurationSeconds" | "snoozeMinutes">): Promise<DesktopSettings>;
  chooseSoundFile(): Promise<string | null>;
  setLaunchAtStartup(enabled: boolean): Promise<void>;
  getActiveReminder(): Promise<ActiveSoundReminder | null>;
  getSoundData(): Promise<string | null>;
  dismissReminder(): Promise<void>;
  snoozeReminder(): Promise<void>;
  openMainWindow(): Promise<void>;
  onRemindersUpdated(listener: (reminders: DesktopReminder[]) => void): () => void;
  onSessionExpired(listener: () => void): () => void;
}

declare global {
  interface Window {
    productivityDesktop: DesktopApi;
  }
}
