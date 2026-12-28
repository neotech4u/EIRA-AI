import test from "node:test";
import assert from "node:assert/strict";
import {
  FOCUS_DEFAULT_MINUTES,
  FOCUS_MAX_MINUTES,
  FOCUS_MIN_MINUTES,
  FOCUS_PRESETS_MIN,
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
} from "../../src/core/focusTimer";

test("preset durations include 25, 45, and 60 minutes", () => {
  assert.deepEqual([...FOCUS_PRESETS_MIN], [25, 45, 60]);
  for (const minutes of FOCUS_PRESETS_MIN) {
    const state = selectFocusDuration(createInitialFocusState(), minutes);
    assert.equal(state.status, "ready");
    assert.equal(state.selectedMinutes, minutes);
    assert.equal(state.durationMs, minutes * 60_000);
    assert.equal(state.remainingMs, minutes * 60_000);
    assert.equal(formatFocusTime(state.remainingMs), `${minutes}:00`);
  }
});

test("validateFocusMinutes accepts whole numbers within bounds and rejects invalid values", () => {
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

  for (const invalid of ["", "   ", 0, -10, 181, 12.5, "abc", Number.NaN, Number.POSITIVE_INFINITY]) {
    const res = validateFocusMinutes(invalid);
    assert.equal(res.ok, false, `expected ${String(invalid)} to fail`);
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

test("timestamp-based lifecycle handles inactivity jumps, pause, resume, completion, and reset", () => {
  const t0 = 1_000_000;
  let state = createInitialFocusState(25);
  assert.equal(state.status, "ready");

  // Start
  state = startFocusTimer(state, t0);
  assert.equal(state.status, "focusing");
  assert.equal(state.endAtMs, t0 + 25 * 60_000);

  // Rapid repeated start is a no-op (never resets deadline)
  assert.equal(startFocusTimer(state, t0 + 5000), state);
  assert.equal(resumeFocusTimer(state, t0 + 5000), state);

  // Simulate 10 minutes of window inactivity in a single tick
  const after10m = tickFocusTimer(state, t0 + 10 * 60_000);
  assert.equal(after10m.completed, false);
  assert.equal(after10m.state.remainingMs, 15 * 60_000);
  assert.equal(formatFocusTime(after10m.state.remainingMs), "15:00");

  // Changing preset while focusing keeps active countdown intact
  const prefChanged = selectFocusDuration(after10m.state, 45);
  assert.equal(prefChanged.status, "focusing");
  assert.equal(prefChanged.selectedMinutes, 45);
  assert.equal(prefChanged.remainingMs, 15 * 60_000);
  assert.equal(prefChanged.endAtMs, t0 + 25 * 60_000);

  // Pause after another 2 minutes (13 minutes remaining)
  const paused = pauseFocusTimer(prefChanged, t0 + 12 * 60_000);
  assert.equal(paused.status, "paused");
  assert.equal(paused.remainingMs, 13 * 60_000);
  assert.equal(paused.endAtMs, null);

  // Repeated pause or start while paused is a no-op
  assert.equal(pauseFocusTimer(paused, t0 + 14 * 60_000), paused);
  assert.equal(startFocusTimer(paused, t0 + 14 * 60_000), paused);

  // Resume 5 minutes later — deadline shifts cleanly by pause gap
  const resumedAt = t0 + 17 * 60_000;
  const resumed = resumeFocusTimer(paused, resumedAt);
  assert.equal(resumed.status, "focusing");
  assert.equal(resumed.remainingMs, 13 * 60_000);
  assert.equal(resumed.endAtMs, resumedAt + 13 * 60_000);

  // Jump past end -> completes exactly once
  const done = tickFocusTimer(resumed, resumedAt + 14 * 60_000);
  assert.equal(done.completed, true);
  assert.equal(done.state.status, "completed");
  assert.equal(done.state.remainingMs, 0);

  // Reset uses the newly selected preference (45m)
  const reset = resetFocusTimer(done.state);
  assert.equal(reset.status, "ready");
  assert.equal(reset.selectedMinutes, 45);
  assert.equal(reset.durationMs, 45 * 60_000);
  assert.equal(reset.remainingMs, 45 * 60_000);
});

test("pause after deadline already passed completes cleanly", () => {
  const t0 = 5_000;
  const started = startFocusTimer(createInitialFocusState(1), t0);
  const pausedLate = pauseFocusTimer(started, t0 + 90_000);
  assert.equal(pausedLate.status, "completed");
  assert.equal(pausedLate.remainingMs, 0);
  assert.equal(pausedLate.endAtMs, null);
});

test("restoreFocusSession validates elapsed time safely across restarts", () => {
  const t0 = 10_000_000;
  const active = startFocusTimer(createInitialFocusState(25), t0);
  const rawActive = serializeFocusSession(active, t0);
  assert.ok(rawActive.length > 0);

  // Restart 10 minutes later -> restored safely as PAUSED with 15 min left
  const restoredUnexpired = restoreFocusSession(rawActive, 25, t0 + 10 * 60_000);
  assert.equal(restoredUnexpired.status, "paused");
  assert.equal(restoredUnexpired.remainingMs, 15 * 60_000);
  assert.equal(restoredUnexpired.endAtMs, null);

  // Restart 30 minutes later (expired) -> discarded cleanly to READY
  const restoredExpired = restoreFocusSession(rawActive, 25, t0 + 30 * 60_000);
  assert.equal(restoredExpired.status, "ready");
  assert.equal(restoredExpired.remainingMs, 25 * 60_000);

  // Paused session persists safely
  const paused = pauseFocusTimer(active, t0 + 5 * 60_000);
  const rawPaused = serializeFocusSession(paused, t0 + 5 * 60_000);
  const restoredPaused = restoreFocusSession(rawPaused, 25, t0 + 60 * 60_000);
  assert.equal(restoredPaused.status, "paused");
  assert.equal(restoredPaused.remainingMs, 20 * 60_000);

  // Ready/completed serialize to empty string
  assert.equal(serializeFocusSession(createInitialFocusState(25), t0), "");

  // Corrupt or tampered JSON falls back cleanly to ready
  assert.equal(restoreFocusSession("{bad-json", 45, t0).status, "ready");
  assert.equal(restoreFocusSession("{bad-json", 45, t0).selectedMinutes, 45);
  assert.equal(
    restoreFocusSession(
      JSON.stringify({
        version: 1,
        status: "focusing",
        selectedMinutes: 25,
        durationMs: 25 * 60_000,
        remainingMs: 25 * 60_000,
        endAtMs: t0 + 999 * 60_000,
        savedAtMs: t0,
      }),
      25,
      t0,
    ).status,
    "ready",
  );
});
