import test from "node:test";
import assert from "node:assert/strict";
import {
  BREAK_MAX_MINUTES,
  BREAK_MIN_MINUTES,
  FOCUS_DEFAULT_MINUTES,
  FOCUS_MAX_MINUTES,
  FOCUS_MIN_MINUTES,
  FOCUS_PRESETS_MIN,
  LONG_BREAK_DEFAULT_MINUTES,
  LONG_BREAK_SUGGEST_AFTER,
  SHORT_BREAK_DEFAULT_MINUTES,
  computeFocusProgress,
  createInitialFocusState,
  formatFocusTime,
  getTimerStatusLabel,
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
} from "../../src/core/focusTimer";

test("preset durations include 25, 45, and 60 minutes", () => {
  assert.deepEqual([...FOCUS_PRESETS_MIN], [25, 45, 60]);
  for (const minutes of FOCUS_PRESETS_MIN) {
    const state = selectFocusDuration(createInitialFocusState(), minutes);
    assert.equal(state.phase, "focus");
    assert.equal(state.status, "ready");
    assert.equal(state.selectedMinutes, minutes);
    assert.equal(state.durationMs, minutes * 60_000);
    assert.equal(state.remainingMs, minutes * 60_000);
    assert.equal(formatFocusTime(state.remainingMs), `${minutes}:00`);
  }
});

test("validateFocusMinutes and validateBreakMinutes enforce whole-number bounds", () => {
  assert.deepEqual(validateFocusMinutes(FOCUS_MIN_MINUTES), {
    ok: true,
    minutes: 1,
  });
  assert.deepEqual(validateFocusMinutes(FOCUS_MAX_MINUTES), {
    ok: true,
    minutes: 180,
  });
  assert.deepEqual(validateFocusMinutes(" 35 "), {
    ok: true,
    minutes: 35,
  });
  for (const invalid of ["", "   ", 0, -10, 181, 12.5, "abc", Number.NaN]) {
    assert.equal(validateFocusMinutes(invalid).ok, false);
  }

  assert.deepEqual(validateBreakMinutes(BREAK_MIN_MINUTES), {
    ok: true,
    minutes: 1,
  });
  assert.deepEqual(validateBreakMinutes(BREAK_MAX_MINUTES), {
    ok: true,
    minutes: 60,
  });
  for (const invalid of ["", 0, -2, 61, 5.5, "nope"]) {
    assert.equal(validateBreakMinutes(invalid).ok, false);
  }

  assert.equal(normalizeFocusMinutes("bad"), FOCUS_DEFAULT_MINUTES);
  assert.equal(normalizeFocusMinutes(0), FOCUS_DEFAULT_MINUTES);
  assert.equal(normalizeFocusMinutes(45), 45);
});

test("formatFocusTime rounds partial seconds up and handles completion/max bounds", () => {
  assert.equal(formatFocusTime(0), "00:00");
  assert.equal(formatFocusTime(-500), "00:00");
  assert.equal(formatFocusTime(1), "00:01");
  assert.equal(formatFocusTime(59_999), "01:00");
  assert.equal(formatFocusTime(60_000), "01:00");
  assert.equal(formatFocusTime(180 * 60_000), "180:00");
});

test("computeFocusProgress tracks elapsed ratio safely in [0, 1]", () => {
  assert.equal(computeFocusProgress(1000, 0), 0);
  assert.equal(computeFocusProgress(1500_000, 1500_000), 0);
  assert.equal(computeFocusProgress(750_000, 1500_000), 0.5);
  assert.equal(computeFocusProgress(0, 1500_000), 1);
  assert.equal(computeFocusProgress(-50, 1500_000), 1);
});

test("timestamp-based focus lifecycle handles inactivity jumps, pause, resume, completion, and reset", () => {
  const t0 = 1_000_000;
  let state = createInitialFocusState(25);
  assert.equal(state.status, "ready");
  assert.equal(state.completedFocusCount, 0);

  state = startFocusTimer(state, t0);
  assert.equal(state.status, "focusing");
  assert.equal(getTimerStatusLabel(state.status, state.phase), "Focusing");
  assert.equal(state.endAtMs, t0 + 25 * 60_000);

  // Rapid repeated start is a no-op
  assert.equal(startFocusTimer(state, t0 + 5000), state);
  assert.equal(resumeFocusTimer(state, t0 + 5000), state);

  // 10m window inactivity jump
  const after10m = tickFocusTimer(state, t0 + 10 * 60_000);
  assert.equal(after10m.completed, false);
  assert.equal(after10m.state.remainingMs, 15 * 60_000);

  // Changing focus preference while active preserves countdown
  const prefChanged = selectFocusDuration(after10m.state, 45);
  assert.equal(prefChanged.selectedMinutes, 45);
  assert.equal(prefChanged.remainingMs, 15 * 60_000);
  assert.equal(prefChanged.endAtMs, t0 + 25 * 60_000);

  // Pause & resume
  const paused = pauseFocusTimer(prefChanged, t0 + 12 * 60_000);
  assert.equal(paused.status, "paused");
  assert.equal(paused.remainingMs, 13 * 60_000);
  assert.equal(pauseFocusTimer(paused, t0 + 14 * 60_000), paused);

  const resumedAt = t0 + 17 * 60_000;
  const resumed = resumeFocusTimer(paused, resumedAt);
  assert.equal(resumed.status, "focusing");
  assert.equal(resumed.endAtMs, resumedAt + 13 * 60_000);

  // Completion increments completedFocusCount exactly once
  const done = tickFocusTimer(resumed, resumedAt + 14 * 60_000);
  assert.equal(done.completed, true);
  assert.equal(done.state.status, "completed");
  assert.equal(done.state.completedFocusCount, 1);

  // Resetting returns to Ready with new preference while keeping count
  const reset = resetFocusTimer(done.state);
  assert.equal(reset.status, "ready");
  assert.equal(reset.selectedMinutes, 45);
  assert.equal(reset.durationMs, 45 * 60_000);
  assert.equal(reset.completedFocusCount, 1);
});

test("focus-break cycles track completed focus count independently and never count skipped/interrupted sessions", () => {
  const t0 = 2_000_000;
  let state = createInitialFocusState(25, 5, 15);

  // Custom break durations apply immediately when configured
  state = selectBreakDuration(state, "shortBreak", 7);
  state = selectBreakDuration(state, "longBreak", 20);
  assert.equal(state.shortBreakMinutes, 7);
  assert.equal(state.longBreakMinutes, 20);

  // Interrupted focus session does NOT count as completed
  state = startFocusTimer(state, t0);
  state = resetFocusTimer(state);
  assert.equal(state.status, "ready");
  assert.equal(state.completedFocusCount, 0);

  // Complete focus #1 -> start short break (7m) -> pause/resume -> complete break
  state = startFocusTimer(state, t0);
  let res = tickFocusTimer(state, t0 + 25 * 60_000);
  assert.equal(res.completed, true);
  assert.equal(res.state.completedFocusCount, 1);

  state = startBreakSession(res.state, "shortBreak", t0 + 25 * 60_000);
  assert.equal(state.phase, "shortBreak");
  assert.equal(state.durationMs, 7 * 60_000);
  assert.equal(getTimerStatusLabel(state.status, state.phase), "On Break");

  const breakPaused = pauseFocusTimer(state, t0 + 27 * 60_000);
  assert.equal(breakPaused.status, "paused");
  assert.equal(breakPaused.remainingMs, 5 * 60_000);

  const breakResumed = resumeFocusTimer(breakPaused, t0 + 29 * 60_000);
  res = tickFocusTimer(breakResumed, t0 + 34 * 60_000);
  assert.equal(res.completed, true);
  assert.equal(res.state.phase, "shortBreak");
  // Completing a break never increments completedFocusCount
  assert.equal(res.state.completedFocusCount, 1);

  // Start focus #2, #3, #4 and reach long-break suggestion threshold
  state = res.state;
  for (let i = 2; i <= LONG_BREAK_SUGGEST_AFTER; i++) {
    state = startNewFocusSession(state, t0 + i * 60 * 60_000);
    assert.equal(state.phase, "focus");
    res = tickFocusTimer(state, t0 + i * 60 * 60_000 + 25 * 60_000);
    assert.equal(res.completed, true);
    assert.equal(res.state.completedFocusCount, i);
    state = res.state;
  }

  // Start long break (20m) then skip it -> returns to Focus Ready without losing count
  state = startBreakSession(state, "longBreak", t0 + 5 * 60 * 60_000);
  assert.equal(state.phase, "longBreak");
  assert.equal(state.durationMs, 20 * 60_000);
  state = skipBreak(state);
  assert.equal(state.phase, "focus");
  assert.equal(state.status, "ready");
  assert.equal(state.completedFocusCount, LONG_BREAK_SUGGEST_AFTER);

  // Manual phase switch resets active countdown cleanly
  state = switchTimerPhase(state, "shortBreak");
  assert.equal(state.phase, "shortBreak");
  assert.equal(state.durationMs, 7 * 60_000);

  // Resetting the cycle clears completedFocusCount while keeping duration prefs
  state = resetTimerCycle(state);
  assert.equal(state.phase, "focus");
  assert.equal(state.status, "ready");
  assert.equal(state.completedFocusCount, 0);
  assert.equal(state.shortBreakMinutes, 7);
  assert.equal(state.longBreakMinutes, 20);
});

test("pause after deadline already passed completes cleanly and counts only focus phases", () => {
  const t0 = 5_000;
  const focus = startFocusTimer(createInitialFocusState(1), t0);
  const pausedLate = pauseFocusTimer(focus, t0 + 90_000);
  assert.equal(pausedLate.status, "completed");
  assert.equal(pausedLate.completedFocusCount, 1);

  const brk = startBreakSession(pausedLate, "shortBreak", t0 + 100_000);
  const brkLate = pauseFocusTimer(brk, t0 + 500_000);
  assert.equal(brkLate.status, "completed");
  assert.equal(brkLate.completedFocusCount, 1);
});

test("restoreFocusSession validates elapsed time for focus, break, and legacy Phase 2.1 snapshots", () => {
  const t0 = 10_000_000;
  const activeBreak = startBreakSession(
    createInitialFocusState(25, 10, 20),
    "shortBreak",
    t0,
  );
  const rawBreak = serializeFocusSession(activeBreak, t0);

  // Unexpired break restored safely as PAUSED
  const restoredBreak = restoreFocusSession(rawBreak, 25, t0 + 4 * 60_000, 5, 15);
  assert.equal(restoredBreak.phase, "shortBreak");
  assert.equal(restoredBreak.status, "paused");
  assert.equal(restoredBreak.remainingMs, 6 * 60_000);
  assert.equal(restoredBreak.shortBreakMinutes, 10);
  assert.equal(restoredBreak.longBreakMinutes, 20);
  assert.equal(restoredBreak.completedFocusCount, 0);

  // Expired break resets cleanly to Focus Ready with saved break preferences
  const expiredBreak = restoreFocusSession(rawBreak, 25, t0 + 15 * 60_000, 5, 15);
  assert.equal(expiredBreak.phase, "focus");
  assert.equal(expiredBreak.status, "ready");
  assert.equal(expiredBreak.shortBreakMinutes, 10);
  assert.equal(expiredBreak.longBreakMinutes, 20);

  // Backwards compatibility: Phase 2.1 payload without `phase` defaults to focus
  const legacyRaw = JSON.stringify({
    version: 1,
    status: "focusing",
    selectedMinutes: 25,
    durationMs: 25 * 60_000,
    remainingMs: 25 * 60_000,
    endAtMs: t0 + 15 * 60_000,
    savedAtMs: t0,
  });
  const legacyRestored = restoreFocusSession(legacyRaw, 25, t0, 5, 15);
  assert.equal(legacyRestored.phase, "focus");
  assert.equal(legacyRestored.status, "paused");
  assert.equal(legacyRestored.shortBreakMinutes, SHORT_BREAK_DEFAULT_MINUTES);
  assert.equal(legacyRestored.longBreakMinutes, LONG_BREAK_DEFAULT_MINUTES);

  // Corrupt or tampered JSON falls back cleanly to Focus Ready
  assert.equal(restoreFocusSession("{bad-json", 45, t0, 6, 18).status, "ready");
  assert.equal(
    restoreFocusSession("{bad-json", 45, t0, 6, 18).shortBreakMinutes,
    6,
  );
  assert.equal(
    restoreFocusSession("{bad-json", 45, t0, 6, 18).longBreakMinutes,
    18,
  );
  assert.equal(
    restoreFocusSession(
      JSON.stringify({
        version: 1,
        phase: "shortBreak",
        status: "focusing",
        selectedMinutes: 25,
        durationMs: 90 * 60_000, // exceeds BREAK_MAX_MINUTES
        remainingMs: 90 * 60_000,
        endAtMs: t0 + 90 * 60_000,
        savedAtMs: t0,
      }),
      25,
      t0,
      5,
      15,
    ).status,
    "ready",
  );
});
