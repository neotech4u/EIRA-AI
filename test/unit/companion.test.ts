import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPANION_META,
  COMPANION_STATES,
  COMPANION_TIMINGS,
  createInitialCompanionSignals,
  resolveCompanionState,
} from "../../src/core/companion";

test("all 9 companion states have status text and aria labels", () => {
  assert.deepEqual(
    [...COMPANION_STATES].sort(),
    [
      "discovering",
      "error",
      "idle",
      "organizing",
      "reading",
      "sleeping",
      "success",
      "thinking",
      "working",
    ],
  );
  for (const state of COMPANION_STATES) {
    assert.ok(COMPANION_META[state].statusText.length > 0);
    assert.ok(COMPANION_META[state].ariaLabel.length > 0);
    assert.ok(COMPANION_META[state].asset.endsWith(".png"));
  }
});

test("resolveCompanionState defaults to idle with no active signals", () => {
  const signals = createInitialCompanionSignals();
  assert.equal(resolveCompanionState(signals), "idle");
});

test("resolveCompanionState prioritizes active tasks over transient, reading, and sleeping", () => {
  const base = createInitialCompanionSignals();

  assert.equal(resolveCompanionState({ ...base, isSleeping: true }), "sleeping");
  assert.equal(
    resolveCompanionState({ ...base, isSleeping: true, isReading: true }),
    "reading",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isSleeping: true,
      isReading: true,
      transient: "success",
    }),
    "success",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isReading: true,
      transient: "error",
    }),
    "error",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      transient: "error",
      isSelectingText: true,
    }),
    "thinking",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isAddingContext: true,
    }),
    "thinking",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isThinking: true,
      isWorking: true,
    }),
    "working",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isWorking: true,
      isDiscovering: true,
    }),
    "discovering",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isDiscovering: true,
      isOrganizing: true,
    }),
    "organizing",
  );
});

test("companion timings are bounded positive durations", () => {
  assert.ok(COMPANION_TIMINGS.successMs >= 1000);
  assert.ok(COMPANION_TIMINGS.errorMs >= 1000);
  assert.ok(COMPANION_TIMINGS.selectionThinkingMs >= 1000);
  assert.ok(COMPANION_TIMINGS.sleepAfterMs >= 60_000);
});
