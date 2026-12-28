export type FocusStatus = "ready" | "focusing" | "paused" | "completed";

export const FOCUS_PRESETS_MIN = [25, 45, 60] as const;
export const FOCUS_MIN_MINUTES = 1;
export const FOCUS_MAX_MINUTES = 180;
export const FOCUS_DEFAULT_MINUTES = 25;

export interface FocusTimerState {
  status: FocusStatus;
  selectedMinutes: number;
  durationMs: number;
  remainingMs: number;
  startedAtMs: number | null;
  endAtMs: number | null;
}

export interface PersistedFocusSession {
  version: 1;
  status: FocusStatus;
  selectedMinutes: number;
  durationMs: number;
  remainingMs: number;
  endAtMs: number | null;
  savedAtMs: number;
}

export type FocusDurationValidation =
  | { ok: true; minutes: number }
  | { ok: false; error: string };

export const FOCUS_STATUS_LABELS: Record<FocusStatus, string> = {
  ready: "Ready",
  focusing: "Focusing",
  paused: "Paused",
  completed: "Completed",
};

/** Validate a custom duration entered in minutes (whole number 1–180). */
export function validateFocusMinutes(
  raw: string | number,
): FocusDurationValidation {
  const text = String(raw ?? "").trim();
  if (!text) {
    return {
      ok: false,
      error: `Enter ${FOCUS_MIN_MINUTES}–${FOCUS_MAX_MINUTES} minutes.`,
    };
  }
  const num = Number(text);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return {
      ok: false,
      error: `Use a whole number from ${FOCUS_MIN_MINUTES} to ${FOCUS_MAX_MINUTES}.`,
    };
  }
  if (num < FOCUS_MIN_MINUTES || num > FOCUS_MAX_MINUTES) {
    return {
      ok: false,
      error: `Choose between ${FOCUS_MIN_MINUTES} and ${FOCUS_MAX_MINUTES} minutes.`,
    };
  }
  return { ok: true, minutes: num };
}

/** Clamp a persisted preference duration safely back to valid bounds. */
export function normalizeFocusMinutes(raw: unknown): number {
  const checked = validateFocusMinutes(
    typeof raw === "number" || typeof raw === "string" ? raw : "",
  );
  return checked.ok ? checked.minutes : FOCUS_DEFAULT_MINUTES;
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
): FocusTimerState {
  const minutes = normalizeFocusMinutes(selectedMinutes);
  const durationMs = minutes * 60_000;
  return {
    status: "ready",
    selectedMinutes: minutes,
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/**
 * Update the preferred duration. When idle or completed, also update the
 * displayed countdown immediately; when focusing or paused, keep the active
 * session intact and remember the new preference for the next reset/start.
 */
export function selectFocusDuration(
  state: FocusTimerState,
  minutes: number,
): FocusTimerState {
  const normalized = normalizeFocusMinutes(minutes);
  if (state.status === "focusing" || state.status === "paused") {
    return { ...state, selectedMinutes: normalized };
  }
  const durationMs = normalized * 60_000;
  return {
    status: "ready",
    selectedMinutes: normalized,
    durationMs,
    remainingMs: durationMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/** Start a focus countdown from ready/completed (no-op if already focusing/paused). */
export function startFocusTimer(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  if (state.status === "focusing" || state.status === "paused") {
    return state;
  }
  const durationMs = state.selectedMinutes * 60_000;
  return {
    status: "focusing",
    selectedMinutes: state.selectedMinutes,
    durationMs,
    remainingMs: durationMs,
    startedAtMs: now,
    endAtMs: now + durationMs,
  };
}

/** Pause an active focus countdown using timestamp-based remaining time. */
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
      status: "completed",
      selectedMinutes: state.selectedMinutes,
      durationMs: state.durationMs,
      remainingMs: 0,
      startedAtMs: null,
      endAtMs: null,
    };
  }
  return {
    status: "paused",
    selectedMinutes: state.selectedMinutes,
    durationMs: state.durationMs,
    remainingMs,
    startedAtMs: null,
    endAtMs: null,
  };
}

/** Resume a paused focus countdown without losing sub-second precision. */
export function resumeFocusTimer(
  state: FocusTimerState,
  now: number,
): FocusTimerState {
  if (state.status !== "paused") {
    return state;
  }
  if (state.remainingMs <= 0) {
    return {
      status: "completed",
      selectedMinutes: state.selectedMinutes,
      durationMs: state.durationMs,
      remainingMs: 0,
      startedAtMs: null,
      endAtMs: null,
    };
  }
  return {
    status: "focusing",
    selectedMinutes: state.selectedMinutes,
    durationMs: state.durationMs,
    remainingMs: state.remainingMs,
    startedAtMs: now,
    endAtMs: now + state.remainingMs,
  };
}

/** Reset the timer back to Ready with the currently selected duration. */
export function resetFocusTimer(state: FocusTimerState): FocusTimerState {
  return createInitialFocusState(state.selectedMinutes);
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
        status: "completed",
        selectedMinutes: state.selectedMinutes,
        durationMs: state.durationMs,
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
    status: state.status,
    selectedMinutes: state.selectedMinutes,
    durationMs: state.durationMs,
    remainingMs: state.remainingMs,
    endAtMs: state.status === "focusing" ? state.endAtMs : null,
    savedAtMs: now,
  };
  return JSON.stringify(payload);
}

/**
 * Restore a persisted session safely after a Zotero restart.
 * - Active countdowns are validated against wall-clock elapsed time and
 *   restored as `paused` (never auto-resumed or completed stale after restart).
 * - Expired, corrupted, or out-of-range sessions reset cleanly to `ready`.
 */
export function restoreFocusSession(
  rawJson: string,
  fallbackMinutes: number,
  now: number,
): FocusTimerState {
  const safeMinutes = normalizeFocusMinutes(fallbackMinutes);
  const text = String(rawJson ?? "").trim();
  if (!text) return createInitialFocusState(safeMinutes);

  let parsed: Partial<PersistedFocusSession> | null;
  try {
    parsed = JSON.parse(text) as Partial<PersistedFocusSession>;
  } catch {
    return createInitialFocusState(safeMinutes);
  }
  if (!parsed || parsed.version !== 1) {
    return createInitialFocusState(safeMinutes);
  }

  const selectedMinutes = normalizeFocusMinutes(
    parsed.selectedMinutes ?? safeMinutes,
  );
  const durationMs = Number(parsed.durationMs);
  const maxDurationMs = FOCUS_MAX_MINUTES * 60_000;
  if (
    !Number.isFinite(durationMs) ||
    durationMs < FOCUS_MIN_MINUTES * 60_000 ||
    durationMs > maxDurationMs
  ) {
    return createInitialFocusState(selectedMinutes);
  }

  if (parsed.status === "focusing") {
    const endAtMs = Number(parsed.endAtMs);
    if (!Number.isFinite(endAtMs) || endAtMs <= now) {
      return createInitialFocusState(selectedMinutes);
    }
    const remainingMs = endAtMs - now;
    if (remainingMs <= 0 || remainingMs > durationMs) {
      return createInitialFocusState(selectedMinutes);
    }
    return {
      status: "paused",
      selectedMinutes,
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
      return createInitialFocusState(selectedMinutes);
    }
    return {
      status: "paused",
      selectedMinutes,
      durationMs,
      remainingMs,
      startedAtMs: null,
      endAtMs: null,
    };
  }

  return createInitialFocusState(selectedMinutes);
}
