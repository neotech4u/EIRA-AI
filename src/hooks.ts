import { config } from "../package.json";
import { companionService } from "./services/companionService";
import { discoveryService } from "./services/discoveryService";
import { focusTimerService } from "./services/focusTimerService";
import { organizerService } from "./services/organizerService";
import { panelStore } from "./ui/store";
import { installWebGlobals } from "./utils/runtime";
import { registerReaderSelectionPopup } from "./zotero/selectionPopup";
import { sidePane } from "./zotero/sidePane";
import { registerPrefsPane } from "./zotero/prefsPane";
import { registerMenus, unregisterMenus } from "./zotero/menus";

function log(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `: ${error.message}` : "";
  Zotero.debug(`[ZRCopilot] ${message}${detail}`);
}

async function onStartup(): Promise<void> {
  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  installWebGlobals();

  // The preference pane and reader popup rely on official Zotero APIs. Their
  // failure must not prevent the side panel from loading, so each step is
  // isolated.
  try {
    await registerPrefsPane();
  } catch (error) {
    log("Could not register preferences pane", error);
  }

  try {
    registerReaderSelectionPopup(sidePane);
  } catch (error) {
    log("Could not register reader selection popup", error);
  }

  try {
    registerMenus();
  } catch (error) {
    log("Could not register EIRA context menus", error);
  }

  try {
    organizerService.registerNotifier();
  } catch (error) {
    log("Could not register organizer notifier", error);
  }

  try {
    await panelStore.initHistory();
  } catch (error) {
    log("Could not load chat history", error);
  }

  try {
    focusTimerService.init();
  } catch (error) {
    log("Could not start focus timer service", error);
  }

  try {
    companionService.init();
    companionService.registerTabObserver();
  } catch (error) {
    log("Could not start companion service", error);
  }

  const windows = Zotero.getMainWindows() as any[];
  for (const win of windows) {
    await onMainWindowLoad(win);
  }

  addon.data.initialized = true;
  log("started");
}

async function onMainWindowLoad(win: any): Promise<void> {
  if (!win?.document) {
    return;
  }
  installWebGlobals(win);
  try {
    win.MozXULElement?.insertFTLIfNeeded(`${config.addonRef}-addon.ftl`);
    sidePane.ensureForWindow(win);
    focusTimerService.registerWindowObserver(win);
    companionService.registerTabObserver();
  } catch (error) {
    // A Zotero markup change must never break the window itself.
    log("Could not inject side panel into main window", error);
  }
}

async function onMainWindowUnload(win: any): Promise<void> {
  try {
    focusTimerService.unregisterWindowObserver(win);
    sidePane.removeForWindow(win);
  } catch (error) {
    log("Could not remove side panel from main window", error);
  }
}

function onPrefsChanged(): void {
  void panelStore.refreshProviderLabel();
  organizerService.refreshMode();
  companionService.refreshPrefs();
}

async function onShutdown(): Promise<void> {
  companionService.dispose();
  focusTimerService.dispose();
  organizerService.unregisterNotifier();
  organizerService.cancel();
  discoveryService.cancel();
  panelStore.stop();
  unregisterMenus();
  try {
    sidePane.removeAll();
  } catch (error) {
    log("Could not remove side panels during shutdown", error);
  }
  // Zotero removes reader selection-popup listeners registered with our
  // plugin ID automatically when the plugin shuts down.
  addon.data.alive = false;
  try {
    delete (Zotero as any)[config.addonInstance];
  } catch (error) {
    log("Could not remove plugin instance", error);
  }
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsChanged,
};
