const api = window.productivityDesktop;
const $ = (selector) => document.querySelector(selector);
let reminders = [];
let messageTimer;
let developerEnvState = null;
let activeApiOrigin = "";

function showMessage(message, isError = false) {
  const element = $("#message");
  element.textContent = message;
  element.classList.toggle("error", isError);
  element.classList.remove("hidden");
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => element.classList.add("hidden"), 5000);
}

function resetDeveloperEnvironmentControls() {
  developerEnvState = null;
  $("#developer-env-section").classList.add("hidden");
  $("#environment-select").value = "production";
  $("#dev-api-origin").value = "";
  $("#dev-origin-row").classList.add("hidden");
}

function setPanelState(signedIn) {
  $("#login-panel").classList.toggle("hidden", signedIn);
  $("#account-panel").classList.toggle("hidden", !signedIn);
  $("#reminders-panel").classList.toggle("hidden", !signedIn);
  $("#sync-button").classList.toggle("hidden", !signedIn);
  if (!signedIn) {
    activeApiOrigin = "";
    resetDeveloperEnvironmentControls();
  }
}

function syncDeveloperUrlVisibility() {
  const isDev = $("#environment-select").value === "development";
  $("#dev-origin-row").classList.toggle("hidden", !isDev);
}

function updateApplyEnvironmentState() {
  const button = $("#apply-environment-button");
  if (!developerEnvState) {
    button.disabled = true;
    return;
  }
  const selected = $("#environment-select").value;
  const devOrigin = $("#dev-api-origin").value.trim();
  const unchanged = selected === developerEnvState.current
    && (selected === "production" || (devOrigin !== "" && devOrigin === activeApiOrigin));
  button.disabled = unchanged;
}

function renderDeveloperEnvironment(state) {
  const section = $("#developer-env-section");
  developerEnvState = state.developerEnvironment ?? null;
  activeApiOrigin = state.settings.apiOrigin;
  if (!developerEnvState) {
    resetDeveloperEnvironmentControls();
    return;
  }
  section.classList.remove("hidden");
  $("#environment-select").value = developerEnvState.current;
  $("#dev-api-origin").value = developerEnvState.developmentOrigin ?? "";
  syncDeveloperUrlVisibility();
  updateApplyEnvironmentState();
}

function formatSchedule(value) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function renderReminders() {
  const list = $("#reminder-list");
  list.replaceChildren();
  $("#empty-state").classList.toggle("hidden", reminders.length !== 0);

  for (const reminder of reminders) {
    const card = document.createElement("article");
    card.className = "reminder-card";
    const detail = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = reminder.title || (reminder.task_id === null ? "Reminder" : `Task ${reminder.task_id} reminder`);
    const time = document.createElement("p");
    time.className = "muted";
    time.textContent = formatSchedule(reminder.scheduled_at);
    const status = document.createElement("span");
    status.className = `status status-${reminder.status}`;
    status.textContent = reminder.status;
    detail.append(title, time, status);

    const mode = document.createElement("select");
    mode.setAttribute("aria-label", `Delivery mode for reminder ${reminder.id}`);
    for (const [value, label] of [["notification", "Notification"], ["sound", "Sound + window"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = reminder.delivery_mode === value;
      mode.append(option);
    }
    mode.disabled = reminder.status !== "scheduled";
    mode.addEventListener("change", async () => {
      try {
        await api.setDeliveryMode(reminder.id, mode.value);
        reminder.delivery_mode = mode.value;
        showMessage("Delivery preference saved on this desktop.");
      } catch (error) {
        showMessage(error.message, true);
      }
    });
    card.append(detail, mode);
    list.append(card);
  }
}

async function sync() {
  const button = $("#sync-button");
  button.disabled = true;
  try {
    reminders = await api.syncReminders();
    renderReminders();
  } catch (error) {
    const state = await api.getState().catch(() => null);
    if (state && !state.user) {
      reminders = [];
      renderReminders();
      setPanelState(false);
      showMessage("Your session expired. Please sign in again.", true);
      return;
    }
    showMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function applyState(state) {
  $("#ring-duration").value = String(state.settings.ringingDurationSeconds);
  $("#snooze-duration").value = String(state.settings.snoozeMinutes);
  $("#launch-startup").checked = state.settings.launchAtStartup;
  $("#launch-startup-setting").classList.toggle("hidden", state.isMsixPackage);
  $("#launch-startup-msix-note").classList.toggle("hidden", !state.isMsixPackage);
  $("#sound-name").textContent = state.settings.soundFilePath?.split(/[\\/]/).at(-1) ?? "No sound selected";
  setPanelState(Boolean(state.user));
  if (state.user) {
    $("#account-name").textContent = state.user.first_name ? `Hello, ${state.user.first_name}` : "Your account";
    $("#account-email").textContent = state.user.email;
    $("#connected-backend").textContent = state.settings.apiOrigin;
  }
  renderDeveloperEnvironment(state);
}

async function loadState() {
  try {
    const state = await api.getState();
    applyState(state);
    if (state.user) await sync();
  } catch (error) {
    showMessage(error.message, true);
  }
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    await api.login($("#email").value, $("#password").value);
    $("#password").value = "";
    const state = await api.getState();
    applyState(state);
    await sync();
    showMessage("Signed in. Reminder sync is running in the background.");
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#environment-select").addEventListener("change", () => {
  syncDeveloperUrlVisibility();
  updateApplyEnvironmentState();
});
$("#dev-api-origin").addEventListener("input", () => updateApplyEnvironmentState());
$("#apply-environment-button").addEventListener("click", async () => {
  const button = $("#apply-environment-button");
  const environment = $("#environment-select").value;
  const devOrigin = $("#dev-api-origin").value.trim();
  button.disabled = true;
  try {
    const nextState = await api.setEnvironment(
      environment,
      environment === "development" ? devOrigin : undefined,
    );
    reminders = [];
    renderReminders();
    applyState(nextState);
    showMessage(`Switched to ${environment === "development" ? "Development" : "Production"}. Please sign in.`);
  } catch (error) {
    showMessage(error.message, true);
    updateApplyEnvironmentState();
  }
});

$("#sync-button").addEventListener("click", () => void sync());
$("#logout-button").addEventListener("click", async () => {
  try {
    await api.logout();
    reminders = [];
    renderReminders();
    setPanelState(false);
    showMessage("Signed out.");
  } catch (error) {
    showMessage(error.message, true);
  }
});

$("#sound-button").addEventListener("click", async () => {
  try {
    const filename = await api.chooseSoundFile();
    if (filename) $("#sound-name").textContent = filename;
  } catch (error) {
    showMessage(error.message, true);
  }
});

$("#test-notification-button").addEventListener("click", async () => {
  try {
    await api.testNotification();
    showMessage("Windows confirmed the test notification.");
  } catch (error) {
    showMessage(error.message, true);
  }
});

async function saveTimingSettings() {
  try {
    await api.updateSettings({
      ringingDurationSeconds: Number($("#ring-duration").value),
      snoozeMinutes: Number($("#snooze-duration").value),
    });
    showMessage("Sound timing settings saved.");
  } catch (error) {
    showMessage(error.message, true);
    await loadState();
  }
}

$("#ring-duration").addEventListener("change", () => void saveTimingSettings());
$("#snooze-duration").addEventListener("change", () => void saveTimingSettings());
$("#launch-startup").addEventListener("change", async (event) => {
  try {
    await api.setLaunchAtStartup(event.currentTarget.checked);
    showMessage("Windows startup preference saved.");
  } catch (error) {
    showMessage(error.message, true);
    event.currentTarget.checked = !event.currentTarget.checked;
  }
});

api.onRemindersUpdated((updated) => {
  reminders = updated;
  renderReminders();
});
api.onSessionExpired(() => {
  reminders = [];
  renderReminders();
  setPanelState(false);
  showMessage("Your session expired. Please sign in again.", true);
});

void loadState();
