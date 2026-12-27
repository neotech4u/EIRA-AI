import {
  COMPANION_META,
  COMPANION_TIMINGS,
  createInitialCompanionSignals,
  resolveCompanionState,
  type CompanionMeta,
  type CompanionSignals,
  type CompanionState,
} from "../core/companion";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";
import { discoveryService } from "./discoveryService";
import { organizerService } from "./organizerService";
import { panelStore } from "../ui/store";

export interface CompanionSnapshot {
  state: CompanionState;
  meta: CompanionMeta;
  signals: CompanionSignals;
}

type TimerHandle = ReturnType<typeof scheduleTimeout>;

/**
 * Centralized event-driven controller for the EIRA companion.
 * Derives state from existing Ask/Organize/Discover stores plus Zotero reader
 * tab and note-save events, ensuring async errors/aborts never trap the
 * companion in a busy state.
 */
class CompanionService {
  private signals: CompanionSignals = createInitialCompanionSignals();
  private state: CompanionState = "idle";
  private listeners = new Set<() => void>();
  private storeUnsubs: Array<() => void> = [];
  private transientTimer: TimerHandle = null;
  private selectionTimer: TimerHandle = null;
  private sleepTimer: TimerHandle = null;
  private tabCleanup: (() => void) | null = null;

  // Track previous store flags to detect genuine transitions (completion vs abort/idle).
  private prevAskStreaming = false;
  private prevLastSavedNote: string | null = null;
  private prevDraft = "";
  private prevActiveTab = "ask";
  private prevChipsLen = 0;
  private prevOrgBusy = false;
  private prevOrgError: string | null = null;
  private prevOrgHistoryLen = 0;
  private prevDiscBusy = false;
  private prevDiscImporting = 0;
  private prevDiscError: string | null = null;

  getSnapshot = (): CompanionSnapshot => ({
    state: this.state,
    meta: COMPANION_META[this.state],
    signals: { ...this.signals },
  });

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Idempotently attach listeners to existing app stores. */
  init(): void {
    if (this.storeUnsubs.length > 0) return;

    const askInit = panelStore.getSnapshot();
    const orgInit = organizerService.getSnapshot();
    const discInit = discoveryService.getSnapshot();
    this.prevAskStreaming = askInit.isStreaming;
    this.prevLastSavedNote = askInit.lastSavedNote;
    this.prevDraft = askInit.draft;
    this.prevActiveTab = askInit.activeTab;
    this.prevChipsLen = askInit.chips.length;
    this.prevOrgBusy = orgInit.busy;
    this.prevOrgError = orgInit.error;
    this.prevOrgHistoryLen = orgInit.history.length;
    this.prevDiscBusy = discInit.busy;
    this.prevDiscImporting = discInit.importingIds.length;
    this.prevDiscError = discInit.error;

    this.storeUnsubs.push(
      panelStore.subscribe(() => this.syncFromAsk()),
      organizerService.subscribe(() => this.syncFromOrganize()),
      discoveryService.subscribe(() => this.syncFromDiscover()),
    );
    this.recompute();
    this.resetSleepTimer();
  }

  /** Attach Zotero tab-selection tracking to detect PDF/reader tabs. */
  registerTabObserver(): void {
    this.unregisterTabObserver();
    const zTabs = (globalThis as any).Zotero_Tabs;
    if (!zTabs) return;

    const updateReadingFromActiveTab = () => {
      try {
        const selected = zTabs.selectedType ?? zTabs._getSelectedTab?.()?.type;
        const isReader =
          selected === "reader" ||
          (typeof zTabs.getTab === "function" &&
            zTabs.selectedID &&
            zTabs.getTab(zTabs.selectedID)?.type === "reader");
        this.setReading(Boolean(isReader));
      } catch {
        this.setReading(false);
      }
    };

    const listeners: Array<() => void> = [];
    if (typeof zTabs.addListener === "function") {
      try {
        const onSelect = () => updateReadingFromActiveTab();
        zTabs.addListener("select", onSelect);
        listeners.push(() => {
          try {
            zTabs.removeListener?.("select", onSelect);
          } catch {
            // Ignore cleanup failure during shutdown.
          }
        });
      } catch {
        // Older or mocked tab API without addListener.
      }
    }

    // Fallback: listen to DOM select event on #tabbrowser-tabs / #zotero-tab-toolbar when available.
    const tabEls: any[] = [];
    try {
      const wins =
        typeof Zotero !== "undefined" && typeof Zotero.getMainWindows === "function"
          ? (Zotero.getMainWindows() as any[])
          : [];
      for (const win of wins) {
        const tabsDeck =
          win?.document?.getElementById?.("tabs-deck") ??
          win?.document?.getElementById?.("zotero-tab-toolbar");
        if (tabsDeck?.addEventListener) {
          const domHandler = () => updateReadingFromActiveTab();
          tabsDeck.addEventListener("select", domHandler);
          tabsDeck.addEventListener("TabSelect", domHandler);
          tabEls.push({ el: tabsDeck, fn: domHandler });
        }
      }
    } catch {
      // Safe fallback when window DOM isn't ready.
    }

    updateReadingFromActiveTab();
    this.tabCleanup = () => {
      for (const fn of listeners) fn();
      for (const { el, fn } of tabEls) {
        try {
          el.removeEventListener("select", fn);
          el.removeEventListener("TabSelect", fn);
        } catch {
          // Ignore.
        }
      }
    };
  }

  unregisterTabObserver(): void {
    this.tabCleanup?.();
    this.tabCleanup = null;
  }

  setReading(isReading: boolean): void {
    if (this.signals.isReading === isReading) return;
    this.signals.isReading = isReading;
    if (isReading) {
      this.signals.isSleeping = false;
      this.clearSleepTimer();
    } else {
      this.resetSleepTimer();
    }
    this.recompute();
  }

  /** Called when the user selects text in a PDF and sends it to EIRA. */
  notifyReaderSelection(): void {
    this.signals.isSleeping = false;
    this.signals.isSelectingText = true;
    this.clearTransient();
    cancelTimeout(this.selectionTimer);
    this.selectionTimer = scheduleTimeout(() => {
      this.selectionTimer = null;
      this.signals.isSelectingText = false;
      this.recompute();
    }, COMPANION_TIMINGS.selectionThinkingMs);
    this.recompute();
    this.resetSleepTimer();
  }

  /** Called after saving an answer as a Zotero note succeeds. */
  notifyNoteSaved(): void {
    this.triggerTransient("success");
  }

  /** Called on genuine user/panel activity to wake EIRA from sleeping. */
  notifyActivity(): void {
    const wasSleeping = this.signals.isSleeping;
    this.signals.isSleeping = false;
    this.resetSleepTimer();
    if (wasSleeping) {
      this.recompute();
    }
  }

  triggerTransient(kind: "success" | "error"): void {
    this.signals.isSleeping = false;
    this.signals.transient = kind;
    cancelTimeout(this.transientTimer);
    const ms =
      kind === "error"
        ? COMPANION_TIMINGS.errorMs
        : COMPANION_TIMINGS.successMs;
    this.transientTimer = scheduleTimeout(() => {
      this.transientTimer = null;
      this.signals.transient = null;
      this.recompute();
    }, ms);
    this.recompute();
    this.resetSleepTimer();
  }

  private clearTransient(): void {
    cancelTimeout(this.transientTimer);
    this.transientTimer = null;
    this.signals.transient = null;
  }

  private clearSleepTimer(): void {
    cancelTimeout(this.sleepTimer);
    this.sleepTimer = null;
  }

  private resetSleepTimer(): void {
    this.clearSleepTimer();
    if (
      this.signals.isReading ||
      this.signals.isThinking ||
      this.signals.isWorking ||
      this.signals.isOrganizing ||
      this.signals.isDiscovering ||
      this.signals.isAddingContext ||
      this.signals.isSelectingText
    ) {
      return;
    }
    this.sleepTimer = scheduleTimeout(() => {
      this.sleepTimer = null;
      const next = resolveCompanionState({
        ...this.signals,
        isSleeping: true,
      });
      if (next === "sleeping") {
        this.signals.isSleeping = true;
        this.recompute();
      }
    }, COMPANION_TIMINGS.sleepAfterMs);
  }

  private syncFromAsk(): void {
    const snap = panelStore.getSnapshot();
    const last = snap.messages[snap.messages.length - 1];
    const assistantWaiting =
      snap.isStreaming &&
      last?.role === "assistant" &&
      last.content.trim().length === 0;
    const assistantStreaming =
      snap.isStreaming &&
      last?.role === "assistant" &&
      last.content.trim().length > 0;

    const userInteracted =
      snap.draft !== this.prevDraft ||
      snap.activeTab !== this.prevActiveTab ||
      snap.chips.length !== this.prevChipsLen;
    if (userInteracted) {
      this.signals.isSleeping = false;
    }

    this.signals.isAddingContext = snap.busyAddingContext;
    this.signals.isThinking = assistantWaiting;
    this.signals.isWorking = assistantStreaming;

    if (snap.isStreaming && !this.prevAskStreaming) {
      this.signals.isSleeping = false;
      this.clearTransient();
    } else if (!snap.isStreaming && this.prevAskStreaming) {
      if (last?.role === "assistant") {
        if (last.error) {
          this.triggerTransient("error");
        } else if (last.stopped) {
          // Interrupted/stopped cleanly returns to reading or idle.
          this.clearTransient();
        } else if (last.content.trim().length > 0) {
          this.triggerTransient("success");
        }
      }
    } else if (
      snap.lastSavedNote &&
      snap.lastSavedNote !== this.prevLastSavedNote
    ) {
      this.triggerTransient("success");
    }

    this.prevAskStreaming = snap.isStreaming;
    this.prevLastSavedNote = snap.lastSavedNote;
    this.prevDraft = snap.draft;
    this.prevActiveTab = snap.activeTab;
    this.prevChipsLen = snap.chips.length;
    this.recompute();
    if (!snap.isStreaming) {
      this.resetSleepTimer();
    } else {
      this.clearSleepTimer();
    }
  }

  private syncFromOrganize(): void {
    const snap = organizerService.getSnapshot();
    this.signals.isOrganizing = snap.busy;

    if (snap.busy && !this.prevOrgBusy) {
      this.signals.isSleeping = false;
      this.clearTransient();
    } else if (!snap.busy && this.prevOrgBusy) {
      if (snap.error) {
        this.triggerTransient("error");
      } else if (snap.status) {
        this.triggerTransient("success");
      }
    } else if (snap.error && snap.error !== this.prevOrgError) {
      this.triggerTransient("error");
    } else if (snap.history.length > this.prevOrgHistoryLen) {
      this.triggerTransient("success");
    }

    this.prevOrgBusy = snap.busy;
    this.prevOrgError = snap.error;
    this.prevOrgHistoryLen = snap.history.length;
    this.recompute();
    if (!snap.busy) this.resetSleepTimer();
    else this.clearSleepTimer();
  }

  private syncFromDiscover(): void {
    const snap = discoveryService.getSnapshot();
    const busy = snap.busy || snap.importingIds.length > 0;
    const wasBusy = this.prevDiscBusy || this.prevDiscImporting > 0;
    this.signals.isDiscovering = busy;

    if (busy && !wasBusy) {
      this.signals.isSleeping = false;
      this.clearTransient();
    } else if (!busy && wasBusy) {
      if (snap.error) {
        this.triggerTransient("error");
      } else if (snap.status && snap.status !== "Search cancelled.") {
        this.triggerTransient("success");
      }
    } else if (snap.error && snap.error !== this.prevDiscError) {
      this.triggerTransient("error");
    }

    this.prevDiscBusy = snap.busy;
    this.prevDiscImporting = snap.importingIds.length;
    this.prevDiscError = snap.error;
    this.recompute();
    if (!busy) this.resetSleepTimer();
    else this.clearSleepTimer();
  }

  private recompute(): void {
    const next = resolveCompanionState(this.signals);
    if (next === this.state) return;
    this.state = next;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        Zotero.debug(`[ZRCopilot] Companion listener failed: ${String(error)}`);
      }
    }
  }

  /** Clear all timers, store subscriptions, and tab observers cleanly on shutdown. */
  dispose(): void {
    this.clearTransient();
    cancelTimeout(this.selectionTimer);
    this.selectionTimer = null;
    this.clearSleepTimer();
    this.unregisterTabObserver();
    for (const unsub of this.storeUnsubs) {
      try {
        unsub();
      } catch {
        // Ignore.
      }
    }
    this.storeUnsubs = [];
    this.prevAskStreaming = false;
    this.prevLastSavedNote = null;
    this.prevDraft = "";
    this.prevActiveTab = "ask";
    this.prevChipsLen = 0;
    this.prevOrgBusy = false;
    this.prevOrgError = null;
    this.prevOrgHistoryLen = 0;
    this.prevDiscBusy = false;
    this.prevDiscImporting = 0;
    this.prevDiscError = null;
    this.signals = createInitialCompanionSignals();
    this.state = "idle";
  }
}

export const companionService = new CompanionService();
