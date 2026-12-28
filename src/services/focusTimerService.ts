import {
  FOCUS_DEFAULT_MINUTES,
  FOCUS_STATUS_LABELS,
  computeFocusProgress,
  createInitialFocusState,
  formatFocusTime,
  normalizeFocusMinutes,
  pauseFocusTimer,
  resetFocusTimer,
  restoreFocusSession,
  resumeFocusTimer,
  selectFocusDuration,
  serializeFocusSession,
  startFocusTimer,
  tickFocusTimer,
  validateFocusMinutes,
  type FocusStatus,
  type FocusTimerState,
} from "../core/focusTimer";
import { getPref, setPref } from "../utils/prefs";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";

export interface FocusTimerSnapshot {
  status: FocusStatus;
  statusLabel: string;
  selectedMinutes: number;
  durationMs: number;
  remainingMs: number;
  formattedTime: string;
  progress: number;
  completedSeq: number;
  validationError: string | null;
}

type TimerHandle = ReturnType<typeof scheduleTimeout>;

/**
 * Timestamp-based Focus Timer service shared across the EIRA side panel.
 * Uses wall-clock deadlines (`endAtMs`) and a single recursive sandbox-safe
 * timeout so accuracy holds across tab switches and hidden/inactive windows.
 */
class FocusTimerService {
  private state: FocusTimerState = createInitialFocusState(FOCUS_DEFAULT_MINUTES);
  private listeners = new Set<() => void>();
  private tickTimer: TimerHandle = null;
  private initialized = false;
  private completedSeq = 0;
  private validationError: string | null = null;
  private windowCleanups = new WeakMap<object, () => void>();
  private allWindowCleanups = new Set<() => void>();

  getSnapshot = (): FocusTimerSnapshot => ({
    status: this.state.status,
    statusLabel: FOCUS_STATUS_LABELS[this.state.status],
    selectedMinutes: this.state.selectedMinutes,
    durationMs: this.state.durationMs,
    remainingMs: this.state.remainingMs,
    formattedTime: formatFocusTime(this.state.remainingMs),
    progress: computeFocusProgress(this.state.remainingMs, this.state.durationMs),
    completedSeq: this.completedSeq,
    validationError: this.validationError,
  });

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Idempotently restore saved duration preference and safe paused session state. */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    const now = Date.now();
    let savedMinutes: number;
    let savedSession: string;
    try {
      savedMinutes = normalizeFocusMinutes(getPref("focusMinutes"));
    } catch {
      savedMinutes = FOCUS_DEFAULT_MINUTES;
    }
    try {
      savedSession = String(getPref("focusSessionJson") ?? "");
    } catch {
      savedSession = "";
    }
    const restored = restoreFocusSession(savedSession, savedMinutes, now);
    this.state = restored;
    // Persist cleaned snapshot so stale/expired sessions are discarded immediately.
    if (savedSession && restored.status === "ready") {
      this.persistSession(now);
    } else if (restored.status === "paused") {
      this.persistSession(now);
    }
    this.emit();
  }

  /** Re-sync timer accuracy whenever a Zotero window regains focus or visibility. */
  registerWindowObserver(win: any): void {
    if (!win || typeof win.addEventListener !== "function") return;
    if (this.windowCleanups.has(win)) return;
    const onFocusOrVisibility = () => {
      this.syncNow();
    };
    const doc = win.document;
    try {
      win.addEventListener("focus", onFocusOrVisibility);
      doc?.addEventListener?.("visibilitychange", onFocusOrVisibility);
      const cleanup = () => {
        try {
          win.removeEventListener("focus", onFocusOrVisibility);
          doc?.removeEventListener?.("visibilitychange", onFocusOrVisibility);
        } catch {
          // Ignore cleanup errors during window close.
        }
        this.windowCleanups.delete(win);
        this.allWindowCleanups.delete(cleanup);
      };
      this.windowCleanups.set(win, cleanup);
      this.allWindowCleanups.add(cleanup);
    } catch {
      // Safe fallback if window rejects event registration.
    }
  }

  unregisterWindowObserver(win: any): void {
    if (!win) return;
    const cleanup = this.windowCleanups.get(win);
    cleanup?.();
  }

  selectPreset(minutes: number): boolean {
    const checked = validateFocusMinutes(minutes);
    if (!checked.ok) {
      this.validationError = checked.error;
      this.emit();
      return false;
    }
    this.validationError = null;
    this.state = selectFocusDuration(this.state, checked.minutes);
    this.persistDuration();
    this.persistSession(Date.now());
    this.emit();
    return true;
  }

  applyCustomMinutes(raw: string | number): boolean {
    const checked = validateFocusMinutes(raw);
    if (!checked.ok) {
      this.validationError = checked.error;
      this.emit();
      return false;
    }
    return this.selectPreset(checked.minutes);
  }

  clearValidationError(): void {
    if (this.validationError === null) return;
    this.validationError = null;
    this.emit();
  }

  start(): void {
    if (this.state.status === "focusing" || this.state.status === "paused") {
      return;
    }
    const now = Date.now();
    this.validationError = null;
    this.state = startFocusTimer(this.state, now);
    this.scheduleNextTick();
    this.persistSession(now);
    this.emit();
  }

  pause(): void {
    if (this.state.status !== "focusing") return;
    const now = Date.now();
    this.clearTickTimer();
    const prevStatus = this.state.status;
    this.state = pauseFocusTimer(this.state, now);
    if (prevStatus === "focusing" && this.state.status === "completed") {
      this.completedSeq += 1;
    }
    this.persistSession(now);
    this.emit();
  }

  resume(): void {
    if (this.state.status !== "paused") return;
    const now = Date.now();
    this.validationError = null;
    this.state = resumeFocusTimer(this.state, now);
    if (this.state.status === "focusing") {
      this.scheduleNextTick();
    } else if (this.state.status === "completed") {
      this.completedSeq += 1;
    }
    this.persistSession(now);
    this.emit();
  }

  reset(): void {
    this.clearTickTimer();
    this.validationError = null;
    const next = resetFocusTimer(this.state);
    if (
      next.status === this.state.status &&
      next.selectedMinutes === this.state.selectedMinutes &&
      next.remainingMs === this.state.remainingMs
    ) {
      return;
    }
    this.state = next;
    this.persistSession(Date.now());
    this.emit();
  }

  /** Recompute remaining time from wall-clock timestamp immediately. */
  syncNow(): void {
    if (this.state.status !== "focusing") return;
    const now = Date.now();
    const { state: next, completed } = tickFocusTimer(this.state, now);
    const changed =
      next.status !== this.state.status ||
      formatFocusTime(next.remainingMs) !==
        formatFocusTime(this.state.remainingMs);
    this.state = next;
    if (completed) {
      this.clearTickTimer();
      this.completedSeq += 1;
      this.persistSession(now);
      this.emit();
      return;
    }
    this.scheduleNextTick();
    if (changed) {
      this.emit();
    }
  }

  private clearTickTimer(): void {
    cancelTimeout(this.tickTimer);
    this.tickTimer = null;
  }

  private scheduleNextTick(): void {
    this.clearTickTimer();
    if (this.state.status !== "focusing" || this.state.endAtMs === null) {
      return;
    }
    const remaining = Math.max(0, this.state.endAtMs - Date.now());
    if (remaining <= 0) {
      this.syncNow();
      return;
    }
    // Align each timeout to the next displayed-second boundary to prevent drift.
    const delay = Math.min(1000, ((remaining - 1) % 1000) + 1);
    this.tickTimer = scheduleTimeout(() => {
      this.tickTimer = null;
      this.syncNow();
    }, delay);
  }

  private persistDuration(): void {
    try {
      setPref("focusMinutes", this.state.selectedMinutes);
    } catch {
      // Ignore pref write failures in non-Zotero tests.
    }
  }

  private persistSession(now: number): void {
    try {
      setPref("focusSessionJson", serializeFocusSession(this.state, now));
    } catch {
      // Ignore pref write failures in non-Zotero tests.
    }
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        Zotero.debug(`[ZRCopilot] Focus timer listener failed: ${String(error)}`);
      }
    }
  }

  /** Clean up active timer handles and window listeners on shutdown. */
  dispose(): void {
    this.clearTickTimer();
    for (const cleanup of [...this.allWindowCleanups]) {
      cleanup();
    }
    this.allWindowCleanups.clear();
    this.initialized = false;
    this.validationError = null;
  }
}

export const focusTimerService = new FocusTimerService();
