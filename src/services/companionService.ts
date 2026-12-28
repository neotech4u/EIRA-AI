import {
  COMPANION_META,
  COMPANION_TIMINGS,
  createInitialCompanionSignals,
  pickCompanionMessage,
  resolveCompanionState,
  shouldShowCompanionMessage,
  type CompanionMessageCategory,
  type CompanionMeta,
  type CompanionSignals,
  type CompanionState,
} from "../core/companion";
import { getPref } from "../utils/prefs";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";
import { discoveryService } from "./discoveryService";
import { focusTimerService } from "./focusTimerService";
import { organizerService } from "./organizerService";
import { panelStore } from "../ui/store";

export interface CompanionSnapshot {
  state: CompanionState;
  meta: CompanionMeta;
  signals: CompanionSignals;
  message: string | null;
  quietMode: boolean;
  isFocusing: boolean;
  isOnBreak: boolean;
  breakKind: "shortBreak" | "longBreak" | null;
}

type TimerHandle = ReturnType<typeof scheduleTimeout>;

/**
 * Centralized event-driven controller for the EIRA companion.
 * Derives state and restrained local-only speech messages from existing
 * Ask/Organize/Discover stores plus Zotero reader tab and panel events.
 */
class CompanionService {
  private signals: CompanionSignals = createInitialCompanionSignals();
  private state: CompanionState = "idle";
  private message: string | null = null;
  private quietMode = false;
  private sessionStarted = false;
  private listeners = new Set<() => void>();
  private storeUnsubs: Array<() => void> = [];
  private transientTimer: TimerHandle = null;
  private selectionTimer: TimerHandle = null;
  private sleepTimer: TimerHandle = null;
  private messageTimer: TimerHandle = null;
  private tabCleanup: (() => void) | null = null;

  private lastMessageByCategory: Partial<
    Record<CompanionMessageCategory, string>
  > = {};
  private lastShownAtByCategory: Partial<
    Record<CompanionMessageCategory, number>
  > = {};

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
  private prevFocusPhase = "focus";
  private prevFocusStatus = "ready";
  private prevFocusStartedSeq = 0;
  private prevFocusCompletedSeq = 0;

  getSnapshot = (): CompanionSnapshot => ({
    state: this.state,
    meta: COMPANION_META[this.state],
    signals: { ...this.signals },
    message: this.message,
    quietMode: this.quietMode,
    isFocusing: this.signals.isFocusing,
    isOnBreak: this.signals.isOnBreak,
    breakKind: this.signals.breakKind,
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
    const focusInit = focusTimerService.getSnapshot();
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
    this.prevFocusPhase = focusInit.phase;
    this.prevFocusStatus = focusInit.status;
    this.prevFocusStartedSeq = focusInit.startedSeq;
    this.prevFocusCompletedSeq = focusInit.completedSeq;
    this.signals.isFocusing =
      focusInit.status === "focusing" && focusInit.phase === "focus";
    this.signals.isOnBreak =
      focusInit.status === "focusing" && focusInit.phase !== "focus";
    this.signals.breakKind =
      this.signals.isOnBreak && focusInit.phase !== "focus"
        ? focusInit.phase
        : null;

    this.quietMode = this.readQuietMode();
    this.storeUnsubs.push(
      panelStore.subscribe(() => this.syncFromAsk()),
      organizerService.subscribe(() => this.syncFromOrganize()),
      discoveryService.subscribe(() => this.syncFromDiscover()),
      focusTimerService.subscribe(() => this.syncFromFocus()),
    );
    this.recompute();
    this.resetSleepTimer();
  }

  private readQuietMode(): boolean {
    try {
      return getPref("quietMode") === true;
    } catch {
      return false;
    }
  }

  refreshPrefs(): void {
    const next = this.readQuietMode();
    if (next === this.quietMode) return;
    this.quietMode = next;
    if (next && this.message) {
      // Immediately clear active automatic speech bubbles when Quiet Mode turns on.
      this.dismissMessage();
      return;
    }
    this.emit();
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
    const wasSleeping = this.signals.isSleeping;
    this.signals.isReading = isReading;
    if (isReading) {
      this.signals.isSleeping = false;
      this.clearSleepTimer();
      this.showMessage(wasSleeping ? "returnIdle" : "openPaper");
    } else {
      this.resetSleepTimer();
    }
    this.recompute();
  }

  /** Called when the user opens or expands the EIRA side panel. */
  notifyPanelOpened(): void {
    const wasSleeping = this.signals.isSleeping;
    this.signals.isSleeping = false;
    this.resetSleepTimer();
    if (wasSleeping) {
      this.showMessage("returnIdle");
    } else {
      this.showMessage("welcome");
    }
    this.recompute();
  }

  /** Called when the user clicks the companion directly (never interrupts AI work). */
  handleClick(): void {
    const wasSleeping = this.signals.isSleeping;
    this.signals.isSleeping = false;
    this.resetSleepTimer();
    const busy =
      this.signals.isThinking ||
      this.signals.isWorking ||
      this.signals.isOrganizing ||
      this.signals.isDiscovering ||
      this.signals.isFocusing;
    if (busy) {
      this.showMessage("clickBusy", { manual: true });
    } else if (wasSleeping) {
      this.showMessage("returnIdle", { manual: true });
    } else {
      this.showMessage("clickIdle", { manual: true });
    }
    this.recompute();
  }

  dismissMessage(): void {
    cancelTimeout(this.messageTimer);
    this.messageTimer = null;
    if (this.message !== null) {
      this.message = null;
      this.emit();
    }
  }

  private showMessage(
    category: CompanionMessageCategory,
    options: { manual?: boolean } = {},
  ): void {
    const manual = Boolean(options.manual);
    const inTimedSession = this.signals.isFocusing || this.signals.isOnBreak;
    const allowedDuringSession =
      category === "error" ||
      category === "noteSaved" ||
      category === "focusStart" ||
      category === "focusComplete" ||
      category === "shortBreakStart" ||
      category === "longBreakStart" ||
      category === "breakComplete";
    if (!manual && inTimedSession && !allowedDuringSession) {
      return;
    }
    const now = Date.now();
    if (
      !shouldShowCompanionMessage(category, {
        quietMode: this.quietMode,
        manual,
        now,
        lastShownAtByCategory: this.lastShownAtByCategory,
      })
    ) {
      return;
    }
    const text = pickCompanionMessage(category, this.lastMessageByCategory);
    if (!text) return;
    this.lastMessageByCategory[category] = text;
    this.lastShownAtByCategory[category] = now;
    this.message = text;
    cancelTimeout(this.messageTimer);
    this.messageTimer = scheduleTimeout(() => {
      this.messageTimer = null;
      if (this.message === text) {
        this.message = null;
        this.emit();
      }
    }, COMPANION_TIMINGS.messageMs);
    this.emit();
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
    this.showMessage("selectPassage");
    this.recompute();
    this.resetSleepTimer();
  }

  /** Called after saving an answer as a Zotero note succeeds. */
  notifyNoteSaved(): void {
    this.triggerTransient("success");
    this.showMessage("noteSaved");
  }

  /** Called on genuine user/panel activity to wake EIRA from sleeping. */
  notifyActivity(): void {
    const wasSleeping = this.signals.isSleeping;
    this.signals.isSleeping = false;
    this.resetSleepTimer();
    if (wasSleeping) {
      this.showMessage("returnIdle");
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
      this.signals.isFocusing ||
      this.signals.isOnBreak ||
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
    if (userInteracted && this.signals.isSleeping) {
      this.signals.isSleeping = false;
      this.showMessage("returnIdle");
    }

    this.signals.isAddingContext = snap.busyAddingContext;
    this.signals.isThinking = assistantWaiting;
    this.signals.isWorking = assistantStreaming;

    if (snap.isStreaming && !this.prevAskStreaming) {
      this.signals.isSleeping = false;
      this.clearTransient();
      if (!this.sessionStarted) {
        this.sessionStarted = true;
        this.showMessage("sessionStart");
      } else {
        this.showMessage("startAsk");
      }
    } else if (!snap.isStreaming && this.prevAskStreaming) {
      if (last?.role === "assistant") {
        if (last.error) {
          this.triggerTransient("error");
          this.showMessage("error");
        } else if (last.stopped) {
          // Interrupted/stopped cleanly returns to reading or idle.
          this.clearTransient();
        } else if (last.content.trim().length > 0) {
          this.triggerTransient("success");
          this.showMessage("completeAnswer");
        }
      }
    } else if (
      snap.lastSavedNote &&
      snap.lastSavedNote !== this.prevLastSavedNote
    ) {
      this.triggerTransient("success");
      this.showMessage("noteSaved");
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
      this.sessionStarted = true;
      this.showMessage("organizing");
    } else if (!snap.busy && this.prevOrgBusy) {
      if (snap.error) {
        this.triggerTransient("error");
        this.showMessage("error");
      } else if (snap.status) {
        this.triggerTransient("success");
      }
    } else if (snap.error && snap.error !== this.prevOrgError) {
      this.triggerTransient("error");
      this.showMessage("error");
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
      this.sessionStarted = true;
      this.showMessage("discovering");
    } else if (!busy && wasBusy) {
      if (snap.error) {
        this.triggerTransient("error");
        this.showMessage("error");
      } else if (snap.status && snap.status !== "Search cancelled.") {
        this.triggerTransient("success");
      }
    } else if (snap.error && snap.error !== this.prevDiscError) {
      this.triggerTransient("error");
      this.showMessage("error");
    }

    this.prevDiscBusy = snap.busy;
    this.prevDiscImporting = snap.importingIds.length;
    this.prevDiscError = snap.error;
    this.recompute();
    if (!busy) this.resetSleepTimer();
    else this.clearSleepTimer();
  }

  private syncFromFocus(): void {
    const snap = focusTimerService.getSnapshot();
    const isRunning = snap.status === "focusing";
    const focusing = isRunning && snap.phase === "focus";
    const onBreak = isRunning && snap.phase !== "focus";
    const breakKind =
      onBreak && snap.phase !== "focus" ? snap.phase : null;
    const wasActive = this.prevFocusStatus === "focusing";
    const started = snap.startedSeq > this.prevFocusStartedSeq;
    const completed = snap.completedSeq > this.prevFocusCompletedSeq;
    const flagsChanged =
      focusing !== this.signals.isFocusing ||
      onBreak !== this.signals.isOnBreak ||
      breakKind !== this.signals.breakKind;

    const prevPhase = this.prevFocusPhase;
    this.signals.isFocusing = focusing;
    this.signals.isOnBreak = onBreak;
    this.signals.breakKind = breakKind;
    this.prevFocusPhase = snap.phase;
    this.prevFocusStatus = snap.status;
    this.prevFocusStartedSeq = snap.startedSeq;
    this.prevFocusCompletedSeq = snap.completedSeq;

    if (completed) {
      this.clearSleepTimer();
      this.triggerTransient("success");
      const completedPhase = snap.lastCompletedPhase ?? prevPhase;
      this.showMessage(
        completedPhase === "focus" ? "focusComplete" : "breakComplete",
      );
      return;
    }

    if (isRunning && (started || !wasActive)) {
      this.signals.isSleeping = false;
      this.clearTransient();
      this.clearSleepTimer();
      if (started) {
        if (snap.phase === "focus") {
          this.showMessage("focusStart");
        } else if (snap.phase === "shortBreak") {
          this.showMessage("shortBreakStart");
        } else {
          this.showMessage("longBreakStart");
        }
      } else {
        // Resuming from paused keeps things quiet.
        this.dismissMessage();
      }
    } else if (!isRunning && wasActive) {
      if (snap.status === "ready") {
        this.clearTransient();
      }
      this.resetSleepTimer();
    } else if (!isRunning && snap.status === "ready" && prevPhase !== snap.phase) {
      this.clearTransient();
    }

    const prevState = this.state;
    this.recompute();
    if (flagsChanged && this.state === prevState) {
      this.emit();
    }
  }

  private recompute(): void {
    const next = resolveCompanionState(this.signals);
    if (next === this.state) return;
    this.state = next;
    this.emit();
  }

  private emit(): void {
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
    cancelTimeout(this.messageTimer);
    this.messageTimer = null;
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
    this.prevFocusPhase = "focus";
    this.prevFocusStatus = "ready";
    this.prevFocusStartedSeq = 0;
    this.prevFocusCompletedSeq = 0;
    this.lastMessageByCategory = {};
    this.lastShownAtByCategory = {};
    this.sessionStarted = false;
    this.message = null;
    this.signals = createInitialCompanionSignals();
    this.state = "idle";
  }
}

export const companionService = new CompanionService();
