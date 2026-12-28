import {
  FOCUS_DEFAULT_MINUTES,
  LONG_BREAK_DEFAULT_MINUTES,
  LONG_BREAK_SUGGEST_AFTER,
  SHORT_BREAK_DEFAULT_MINUTES,
  TIMER_PHASE_LABELS,
  computeFocusProgress,
  createInitialFocusState,
  formatFocusTime,
  getPhaseMinutes,
  getTimerStatusLabel,
  normalizeBreakMinutes,
  normalizeFocusMinutes,
  pauseFocusTimer,
  resetFocusTimer,
  resetTimerCycle,
  restoreFocusSession,
  resumeFocusTimer,
  selectBreakDuration,
  selectFocusDuration,
  serializeFocusSession,
  skipBreak,
  startBreakSession,
  startFocusTimer,
  startNewFocusSession,
  switchTimerPhase,
  tickFocusTimer,
  validateBreakMinutes,
  validateFocusMinutes,
  type FocusStatus,
  type FocusTimerState,
  type TimerPhase,
} from "../core/focusTimer";
import { getPref, setPref } from "../utils/prefs";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";

export interface FocusTimerSnapshot {
  phase: TimerPhase;
  phaseLabel: string;
  phaseMinutes: number;
  status: FocusStatus;
  statusLabel: string;
  selectedMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  completedFocusCount: number;
  suggestLongBreak: boolean;
  durationMs: number;
  remainingMs: number;
  formattedTime: string;
  progress: number;
  startedSeq: number;
  completedSeq: number;
  lastCompletedPhase: TimerPhase | null;
  validationError: string | null;
  breakValidationError: string | null;
}

type TimerHandle = ReturnType<typeof scheduleTimeout>;

/**
 * Timestamp-based Focus & Break Timer service shared across the EIRA side panel.
 * Uses wall-clock deadlines (`endAtMs`) and a single recursive sandbox-safe
 * timeout so accuracy holds across tab switches and hidden/inactive windows.
 */
class FocusTimerService {
  private state: FocusTimerState = createInitialFocusState(
    FOCUS_DEFAULT_MINUTES,
    SHORT_BREAK_DEFAULT_MINUTES,
    LONG_BREAK_DEFAULT_MINUTES,
  );
  private listeners = new Set<() => void>();
  private tickTimer: TimerHandle = null;
  private initialized = false;
  private startedSeq = 0;
  private completedSeq = 0;
  private lastCompletedPhase: TimerPhase | null = null;
  private validationError: string | null = null;
  private breakValidationError: string | null = null;
  private windowCleanups = new WeakMap<object, () => void>();
  private allWindowCleanups = new Set<() => void>();

  getSnapshot = (): FocusTimerSnapshot => ({
    phase: this.state.phase,
    phaseLabel: TIMER_PHASE_LABELS[this.state.phase],
    phaseMinutes: getPhaseMinutes(this.state),
    status: this.state.status,
    statusLabel: getTimerStatusLabel(this.state.status, this.state.phase),
    selectedMinutes: this.state.selectedMinutes,
    shortBreakMinutes: this.state.shortBreakMinutes,
    longBreakMinutes: this.state.longBreakMinutes,
    completedFocusCount: this.state.completedFocusCount,
    suggestLongBreak:
      this.state.completedFocusCount >= LONG_BREAK_SUGGEST_AFTER &&
      this.state.completedFocusCount % LONG_BREAK_SUGGEST_AFTER === 0,
    durationMs: this.state.durationMs,
    remainingMs: this.state.remainingMs,
    formattedTime: formatFocusTime(this.state.remainingMs),
    progress: computeFocusProgress(this.state.remainingMs, this.state.durationMs),
    startedSeq: this.startedSeq,
    completedSeq: this.completedSeq,
    lastCompletedPhase: this.lastCompletedPhase,
    validationError: this.validationError,
    breakValidationError: this.breakValidationError,
  });

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Idempotently restore saved duration preferences and safe paused session state. */
  init(): void {
    if (this.initialized) return;
    this.initialized = true;
    const now = Date.now();
    let savedFocus: number;
    let savedShort: number;
    let savedLong: number;
    let savedSession: string;
    try {
      savedFocus = normalizeFocusMinutes(getPref("focusMinutes"));
    } catch {
      savedFocus = FOCUS_DEFAULT_MINUTES;
    }
    try {
      savedShort = normalizeBreakMinutes(
        getPref("shortBreakMinutes"),
        SHORT_BREAK_DEFAULT_MINUTES,
      );
    } catch {
      savedShort = SHORT_BREAK_DEFAULT_MINUTES;
    }
    try {
      savedLong = normalizeBreakMinutes(
        getPref("longBreakMinutes"),
        LONG_BREAK_DEFAULT_MINUTES,
      );
    } catch {
      savedLong = LONG_BREAK_DEFAULT_MINUTES;
    }
    try {
      savedSession = String(getPref("focusSessionJson") ?? "");
    } catch {
      savedSession = "";
    }
    const restored = restoreFocusSession(
      savedSession,
      savedFocus,
      now,
      savedShort,
      savedLong,
    );
    this.state = restored;
    // Persist cleaned snapshot so stale/expired sessions are discarded immediately.
    if (savedSession && (restored.status === "ready" || restored.status === "paused")) {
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

  applyBreakMinutes(
    kind: "shortBreak" | "longBreak",
    raw: string | number,
  ): boolean {
    const checked = validateBreakMinutes(raw);
    if (!checked.ok) {
      this.breakValidationError = checked.error;
      this.emit();
      return false;
    }
    this.breakValidationError = null;
    this.state = selectBreakDuration(this.state, kind, checked.minutes);
    this.persistBreakDurations();
    this.persistSession(Date.now());
    this.emit();
    return true;
  }

  clearValidationError(): void {
    if (this.validationError === null && this.breakValidationError === null) {
      return;
    }
    this.validationError = null;
    this.breakValidationError = null;
    this.emit();
  }

  /** Manually switch between Focus, Short Break, and Long Break (clears active countdown without counting completion). */
  selectPhase(phase: TimerPhase): void {
    if (this.state.phase === phase && this.state.status === "ready") return;
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = switchTimerPhase(this.state, phase);
    this.persistSession(Date.now());
    this.emit();
  }

  start(): void {
    if (this.state.status === "focusing" || this.state.status === "paused") {
      return;
    }
    const now = Date.now();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = startFocusTimer(this.state, now);
    this.startedSeq += 1;
    this.scheduleNextTick();
    this.persistSession(now);
    this.emit();
  }

  /** Start a short or long break immediately (independent from focus countdown). */
  startBreak(kind: "shortBreak" | "longBreak"): void {
    const now = Date.now();
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = startBreakSession(this.state, kind, now);
    this.startedSeq += 1;
    this.scheduleNextTick();
    this.persistSession(now);
    this.emit();
  }

  /** Start a fresh focus session immediately (e.g. after completing or skipping a break). */
  startNextFocus(): void {
    const now = Date.now();
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = startNewFocusSession(this.state, now);
    this.startedSeq += 1;
    this.scheduleNextTick();
    this.persistSession(now);
    this.emit();
  }

  /** Skip the current break or completion offer and return cleanly to Focus · Ready. */
  skipBreak(): void {
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = skipBreak(this.state);
    this.persistSession(Date.now());
    this.emit();
  }

  pause(): void {
    if (this.state.status !== "focusing") return;
    const now = Date.now();
    this.clearTickTimer();
    const prevPhase = this.state.phase;
    this.state = pauseFocusTimer(this.state, now);
    if (this.state.status === "completed") {
      this.completedSeq += 1;
      this.lastCompletedPhase = prevPhase;
    }
    this.persistSession(now);
    this.emit();
  }

  resume(): void {
    if (this.state.status !== "paused") return;
    const now = Date.now();
    this.validationError = null;
    this.breakValidationError = null;
    const prevPhase = this.state.phase;
    this.state = resumeFocusTimer(this.state, now);
    if (this.state.status === "focusing") {
      this.scheduleNextTick();
    } else if (this.state.status === "completed") {
      this.completedSeq += 1;
      this.lastCompletedPhase = prevPhase;
    }
    this.persistSession(now);
    this.emit();
  }

  /** Reset the current phase back to Ready (interrupted sessions do not count as completed). */
  reset(): void {
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    const next = resetFocusTimer(this.state);
    if (
      next.phase === this.state.phase &&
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

  /** Stop the current session at any time without counting it as completed. */
  stop(): void {
    this.reset();
  }

  /** Reset the entire focus–break cycle back to Focus · Ready with count 0. */
  resetCycle(): void {
    this.clearTickTimer();
    this.validationError = null;
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
    this.state = resetTimerCycle(this.state);
    this.persistSession(Date.now());
    this.emit();
  }

  /** Recompute remaining time from wall-clock timestamp immediately. */
  syncNow(): void {
    if (this.state.status !== "focusing") return;
    const now = Date.now();
    const prevPhase = this.state.phase;
    const { state: next, completed } = tickFocusTimer(this.state, now);
    const changed =
      next.status !== this.state.status ||
      formatFocusTime(next.remainingMs) !==
        formatFocusTime(this.state.remainingMs);
    this.state = next;
    if (completed) {
      this.clearTickTimer();
      this.completedSeq += 1;
      this.lastCompletedPhase = prevPhase;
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

  private persistBreakDurations(): void {
    try {
      setPref("shortBreakMinutes", this.state.shortBreakMinutes);
      setPref("longBreakMinutes", this.state.longBreakMinutes);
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
    this.breakValidationError = null;
    this.lastCompletedPhase = null;
  }
}

export const focusTimerService = new FocusTimerService();
