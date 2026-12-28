export type TimerPhase = "focus" | "shortBreak" | "longBreak";
export type FocusStatus = "ready" | "focusing" | "paused" | "completed";

export const FOCUS_PRESETS_MIN = [25, 45, 60] as const;
export const FOCUS_MIN_MINUTES = 1;
export const FOCUS_MAX_MINUTES = 180;
export const FOCUS_DEFAULT_MINUTES = 25;

export const BREAK_MIN_MINUTES = 1;
export const BREAK_MAX_MINUTES = 60;
export const SHORT_BREAK_DEFAULT_MINUTES = 5;
export const LONG_BREAK_DEFAULT_MINUTES = 15;
export const LONG_BREAK_SUGGEST_AFTER = 4;

export interface FocusTimerState {
  phase: TimerPhase;
  status: FocusStatus;
  selectedMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  completedFocusCount: number;
  durationMs: number;
  remainingMs: number;
  startedAtMs: number | null;
  endAtMs: number | null;
}

export interface PersistedFocusSession {
  version: 1;
  phase?: TimerPhase;
  status: FocusStatus;
  selectedMinutes: number;
  shortBreakMinutes?: number;
  longBreakMinutes?: number;
  durationMs: number;
  remainingMs: number;
  endAtMs: number | null;
  savedAtMs: number;
}

export type FocusDurationValidation =
  | { ok: true; minutes: number }
  | { ok: false; error: string };

export const TIMER_PHASE_LABELS: Record<TimerPhase, string> = {
  focus: "Focus",
  shortBreak: "Short Break",
  longBreak: "Long Break",
};

export const FOCUS_STATUS_LABELS: Record<FocusStatus, string> = {
  ready: "Ready",
  focusing: "Focusing",
  paused: "Paused",
  completed: "Completed",
};

/** Phase-aware human-readable timer status label. */
export function getTimerStatusLabel(
  status: FocusStatus,
  phase: TimerPhase,
): string {
  if (status === "focusing") {
    return phase === "focus" ? "Focusing" : "On Break";
  }
  return FOCUS_STATUS_LABELS[status];
}

function validateWholeMinutes(
  raw: string | number,
  min: number,
  max: number,
): FocusDurationValidation {
  const text = String(raw ?? "").trim();
  if (!text) {
    return {
      ok: false,
      error: `Enter ${min}–${max} minutes.`,
    };
  }
  const num = Number(text);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return {
      ok: false,
      error: `Use a whole number from ${min} to ${max}.`,
    };
  }
  if (num < min || num > max) {
    return {
      ok: false,
      error: `Choose between ${min} and ${max} minutes.`,
    };
  }
  return { ok: true, minutes: num };
}

/** Validate a custom focus duration entered in minutes (whole number 1–180). */
export function validateFocusMinutes(
  raw: string | number,
): FocusDurationValidation {
  return validateWholeMinutes(raw, FOCUS_MIN_MINUTES, FOCUS_MAX_MINUTES);
}

/** Validate a custom break duration entered in minutes (whole number 1–60). */
export function validateBreakMinutes(
  raw: string | number,
): FocusDurationValidation {
  return validateWholeMinutes(raw, BREAK_MIN_MINUTES, BREAK_MAX_MINUTES);
}

/** Clamp a persisted focus preference duration safely back to valid bounds. */
export function normalizeFocusMinutes(raw: unknown): number {
  const checked = validateFocusMinutes(
    typeof raw === "number" || typeof raw === "string" ? raw : "",
  );
  return checked.ok ? checked.minutes : FOCUS_DEFAULT_MINUTES;
}

/** Clamp a persisted break preference duration safely back to valid bounds. */
export function normalizeBreakMinutes(
  raw: unknown,
  fallback: number,
): number {
  const checked = validateBreakMinutes(
    typeof raw === "number" || typeof raw === "string" ? raw : "",
  );
  return checked.ok ? checked.minutes : fallback;
}

/** Return the configured duration in minutes for a phase. */
export function getPhaseMinutes(
  state: Pick<
    FocusTimerState,
    "phase" | "selectedMinutes" | "shortBreakMinutes" | "longBreakMinutes"
  >,
  phase: TimerPhase = state.phase,
): number {
  if (phase === "shortBreak") return state.shortBreakMinutes;
  if (phase === "longBreak") return state.longBreakMinutes;
  return state.selectedMinutes;
}

/** Format remaining milliseconds as MM:SS (rounding up partial seconds). */
export function formatFocusTime(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Elapsed progress in [0, 1] for progress indicators. */
export function computeFocusProgress(
  remainingMs: number,
  durationMs: number,
): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  const elapsed = durationMs - Math.max(0, Math.min(durationMs, remainingMs));
  return Math.max(0, Math.min(1, elapsed / durationMs));
}

export function createInitialFocusState(
  selectedMinutes: number = FOCUS_DEFAULT_MINUTES,
  shortBreakMinutes: number = SHORT_BREAK_DEFAULT_MINUTES,
  longBreakMinutes: number = LONG_BREAK_DEFAULT_MINUTES,
): FocusTimerState {
  const focusMin = normalizeFocusMinutes(selectedMinutes);
  const shortMin = normalizeBreakMinutes(
    shortBreakMinutes,
    SHORT_BREAK_DEFAULT_MINUTES,
  );
  const longMin = normalizeBreakMinutes(
    longBreakMinutes,
    LONG_BREAK_DEFAULT_MINUTES,
  );
  const durationMs = focusMin * 60_000;
  return {
    phase: "focus",
    status: "ready",
    selectedMinutes: focusMin,
    shortBreakMinutes: shortMin,
    longBreakMinutes: longMin,
    completedFocusCount: 0,
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/**
 * Update the preferred focus duration. When on Focus and idle/completed, also
 * update the displayed countdown immediately; when running/paused or on a
 * break, preserve the active countdown and apply the new preference later.
 */
export function selectFocusDuration(
  state: FocusTimerState,
  minutes: number,
): FocusTimerState {
  const normalized = normalizeFocusMinutes(minutes);
  if (
    state.phase !== "focus" ||
    state.status === "focusing" ||
    state.status === "paused"
  ) {
    return { ...state, selectedMinutes: normalized };
  }
  const durationMs = normalized * 60_000;
  return {
    ...state,
    status: "ready",
    selectedMinutes: normalized,
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/**
 * Update short or long break duration preference. Updates the visible timer
 * immediately only if currently viewing that break phase while ready/completed.
 */
export function selectBreakDuration(
  state: FocusTimerState,
  kind: "shortBreak" | "longBreak",
  minutes: number,
): FocusTimerState {
  const fallback =
    kind === "shortBreak"
      ? SHORT_BREAK_DEFAULT_MINUTES
      : LONG_BREAK_DEFAULT_MINUTES;
  const normalized = normalizeBreakMinutes(minutes, fallback);
  const next =
    kind === "shortBreak"
      ? { ...state, shortBreakMinutes: normalized }
      : { ...state, longBreakMinutes: normalized };
  if (
    state.phase !== kind ||
    state.status === "focusing" ||
    state.status === "paused"
  ) {
    return next;
  }
  const durationMs = normalized * 60_000;
  return {
    ...next,
    status: "ready",
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/** Switch to a phase in Ready state without changing completedFocusCount. */
export function switchTimerPhase(
  state: FocusTimerState,
  phase: TimerPhase,
): FocusTimerState {
  const durationMs = getPhaseMinutes(state, phase) * 60_000;
  return {
    ...state,
    phase,
    status: "ready",
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/** Start the current phase from ready/completed (no-op if running or paused). */
export function startFocusTimer(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  if (state.status === "focusing" || state.status === "paused") {
    return state;
  }
  const durationMs = getPhaseMinutes(state, state.phase) * 60_000;
  return {
    ...state,
    status: "focusing",
    durationMs,
    remainingMs: durationMs,
    startedAtMs: now,
    endAtMs: now + durationMs,
  };
}

/** Switch directly into a short or long break and start its countdown. */
export function startBreakSession(
  state: FocusTimerState,
  kind: "shortBreak" | "longBreak",
  now: number,
): FocusTimerState {
  const prepared = switchTimerPhase(state, kind);
  return startFocusTimer(prepared, now);
}

/** Switch directly into a fresh focus session and start its countdown. */
export function startNewFocusSession(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  const prepared = switchTimerPhase(state, "focus");
  return startFocusTimer(prepared, now);
}

/** Skip a break (or break prompt) and return cleanly to Focus · Ready. */
export function skipBreak(state: FocusTimerState): FocusTimerState {
  return switchTimerPhase(state, "focus");
}

/** Pause an active focus or break countdown using timestamp-based remaining time. */
export function pauseFocusTimer(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  if (state.status !== "focusing" || state.endAtMs === null) {
    return state;
  }
  const remainingMs = Math.max(0, state.endAtMs - now);
  if (remainingMs <= 0) {
    return {
      ...state,
      status: "completed",
      completedFocusCount:
        state.phase === "focus"
          ? state.completedFocusCount + 1
          : state.completedFocusCount,
      remainingMs: 0,
      startedAtMs: null,
      endAtMs: null,
    };
  }
  return {
    ...state,
    status: "paused",
    remainingMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/** Resume a paused focus or break countdown without losing sub-second precision. */
export function resumeFocusTimer(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  if (state.status !== "paused") {
    return state;
  }
  if (state.remainingMs <= 0) {
    return {
      ...state,
      status: "completed",
      completedFocusCount:
        state.phase === "focus"
          ? state.completedFocusCount + 1
          : state.completedFocusCount,
      remainingMs: 0,
      startedAtMs: null,
      endAtMs: null,
    };
  }
  return {
    ...state,
    status: "focusing",
    startedAtMs: now,
    endAtMs: now + state.remainingMs,
  };
}

/** Reset the current phase back to Ready (does not count as completed). */
export function resetFocusTimer(state: FocusTimerState): FocusTimerState {
  return switchTimerPhase(state, state.phase);
}

/** Reset the entire focus–break cycle back to Focus · Ready with count 0. */
export function resetTimerCycle(state: FocusTimerState): FocusTimerState {
  return createInitialFocusState(
    state.selectedMinutes,
    state.shortBreakMinutes,
    state.longBreakMinutes,
  );
}

/** Recompute remaining time from the wall-clock deadline (`endAtMs`). */
export function tickFocusTimer(
  state: FocusTimerState,
  now: number,
): { state: FocusTimerState; completed: boolean } {
  if (state.status !== "focusing" || state.endAtMs === null) {
    return { state, completed: false };
  }
  const remainingMs = Math.max(0, state.endAtMs - now);
  if (remainingMs <= 0) {
    return {
      state: {
        ...state,
        status: "completed",
        completedFocusCount:
          state.phase === "focus"
            ? state.completedFocusCount + 1
            : state.completedFocusCount,
        remainingMs: 0,
        startedAtMs: null,
        endAtMs: null,
      },
      completed: true,
    };
  }
  if (remainingMs === state.remainingMs) {
    return { state, completed: false };
  }
  return {
    state: { ...state, remainingMs },
    completed: false,
  };
}

/** Serialize active or paused sessions for safe recovery across Zotero restarts. */
export function serializeFocusSession(
  state: FocusTimerState,
  now: number,
): string {
  if (state.status !== "focusing" && state.status !== "paused") {
    return "";
  }
  const payload: PersistedFocusSession = {
    version: 1,
    phase: state.phase,
    status: state.status,
    selectedMinutes: state.selectedMinutes,
    shortBreakMinutes: state.shortBreakMinutes,
    longBreakMinutes: state.longBreakMinutes,
    durationMs: state.durationMs,
    remainingMs: state.remainingMs,
    endAtMs: state.status === "focusing" ? state.endAtMs : null,
    savedAtMs: now,
  };
  return JSON.stringify(payload);
}

function isTimerPhase(value: unknown): value is TimerPhase {
  return value === "focus" || value === "shortBreak" || value === "longBreak";
}

/**
 * Restore a persisted focus or break session safely after a Zotero restart.
 * - Active countdowns are validated against wall-clock elapsed time and
 *   restored as `paused` (never auto-resumed or completed stale after restart).
 * - Expired, corrupted, or out-of-range sessions reset cleanly to `Focus · Ready`.
 * - Backwards-compatible with Phase 2.1 snapshots missing `phase`/break prefs.
 */
export function restoreFocusSession(
  rawJson: string,
  fallbackFocusMinutes: number,
  now: number,
  fallbackShortBreakMinutes: number = SHORT_BREAK_DEFAULT_MINUTES,
  fallbackLongBreakMinutes: number = LONG_BREAK_DEFAULT_MINUTES,
): FocusTimerState {
  const safeFocus = normalizeFocusMinutes(fallbackFocusMinutes);
  const safeShort = normalizeBreakMinutes(
    fallbackShortBreakMinutes,
    SHORT_BREAK_DEFAULT_MINUTES,
  );
  const safeLong = normalizeBreakMinutes(
    fallbackLongBreakMinutes,
    LONG_BREAK_DEFAULT_MINUTES,
  );
  const text = String(rawJson ?? "").trim();
  if (!text) return createInitialFocusState(safeFocus, safeShort, safeLong);

  let parsed: Partial<PersistedFocusSession> | null;
  try {
    parsed = JSON.parse(text) as Partial<PersistedFocusSession>;
  } catch {
    return createInitialFocusState(safeFocus, safeShort, safeLong);
  }
  if (!parsed || parsed.version !== 1) {
    return createInitialFocusState(safeFocus, safeShort, safeLong);
  }

  const phase: TimerPhase = isTimerPhase(parsed.phase) ? parsed.phase : "focus";
  const selectedMinutes = normalizeFocusMinutes(
    parsed.selectedMinutes ?? safeFocus,
  );
  const shortBreakMinutes = normalizeBreakMinutes(
    parsed.shortBreakMinutes ?? safeShort,
    safeShort,
  );
  const longBreakMinutes = normalizeBreakMinutes(
    parsed.longBreakMinutes ?? safeLong,
    safeLong,
  );
  const maxMinutes =
    phase === "focus" ? FOCUS_MAX_MINUTES : BREAK_MAX_MINUTES;
  const durationMs = Number(parsed.durationMs);
  if (
    !Number.isFinite(durationMs) ||
    durationMs < FOCUS_MIN_MINUTES * 60_000 ||
    durationMs > maxMinutes * 60_000
  ) {
    return createInitialFocusState(
      selectedMinutes,
      shortBreakMinutes,
      longBreakMinutes,
    );
  }

  if (parsed.status === "focusing") {
    const endAtMs = Number(parsed.endAtMs);
    if (!Number.isFinite(endAtMs) || endAtMs <= now) {
      return createInitialFocusState(
        selectedMinutes,
        shortBreakMinutes,
        longBreakMinutes,
      );
    }
    const remainingMs = endAtMs - now;
    if (remainingMs <= 0 || remainingMs > durationMs) {
      return createInitialFocusState(
        selectedMinutes,
        shortBreakMinutes,
        longBreakMinutes,
      );
    }
    return {
      phase,
      status: "paused",
      selectedMinutes,
      shortBreakMinutes,
      longBreakMinutes,
      completedFocusCount: 0,
      durationMs,
      remainingMs,
      startedAtMs: null,
      endAtMs: null,
    };
  }

  if (parsed.status === "paused") {
    const remainingMs = Number(parsed.remainingMs);
    if (
      !Number.isFinite(remainingMs) ||
      remainingMs <= 0 ||
      remainingMs > durationMs
    ) {
      return createInitialFocusState(
        selectedMinutes,
        shortBreakMinutes,
        longBreakMinutes,
      );
    }
    return {
      phase,
      status: "paused",
      selectedMinutes,
      shortBreakMinutes,
      longBreakMinutes,
      completedFocusCount: 0,
      durationMs,
      remainingMs,
      startedAtMs: null,
      endAtMs: null,
    };
  }

  return createInitialFocusState(
    selectedMinutes,
    shortBreakMinutes,
    longBreakMinutes,
  );
}
