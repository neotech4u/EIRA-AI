import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPANION_MESSAGES,
  COMPANION_META,
  COMPANION_STATES,
  COMPANION_TIMINGS,
  type CompanionMessageCategory,
  createInitialCompanionSignals,
  pickCompanionMessage,
  resolveCompanionState,
  shouldShowCompanionMessage,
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
      isSleeping: true,
      isReading: true,
      isFocusing: true,
    }),
    "working",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isFocusing: true,
      transient: "success",
    }),
    "success",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isFocusing: true,
      isThinking: true,
    }),
    "thinking",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isReading: true,
      isOnBreak: true,
      breakKind: "shortBreak",
    }),
    "idle",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isReading: true,
      isOnBreak: true,
      breakKind: "longBreak",
    }),
    "sleeping",
  );
  assert.equal(
    resolveCompanionState({
      ...base,
      isOnBreak: true,
      breakKind: "longBreak",
      transient: "success",
    }),
    "success",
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
  assert.ok(COMPANION_TIMINGS.messageMs >= 1500);
  assert.ok(COMPANION_TIMINGS.eventCooldownMs >= 5_000);
  assert.ok(COMPANION_TIMINGS.actionCooldownMs >= 1_000);
  assert.ok(COMPANION_TIMINGS.openGreetingCooldownMs >= 60_000);
});

test("all companion message categories contain non-empty predefined phrases", () => {
  const expectedCategories: CompanionMessageCategory[] = [
    "welcome",
    "sessionStart",
    "returnIdle",
    "openPaper",
    "selectPassage",
    "startAsk",
    "completeAnswer",
    "organizing",
    "discovering",
    "noteSaved",
    "error",
    "focusStart",
    "focusComplete",
    "shortBreakStart",
    "longBreakStart",
    "breakComplete",
    "clickIdle",
    "clickBusy",
  ];
  assert.deepEqual(
    Object.keys(COMPANION_MESSAGES).sort(),
    [...expectedCategories].sort(),
  );
  for (const category of expectedCategories) {
    const pool = COMPANION_MESSAGES[category];
    assert.ok(pool.length >= 2, `${category} should have multiple phrases`);
    for (const phrase of pool) {
      assert.equal(typeof phrase, "string");
      assert.ok(phrase.trim().length > 0);
    }
  }
});

test("pickCompanionMessage avoids repeating the immediately previous phrase", () => {
  const pool = COMPANION_MESSAGES.welcome;
  for (const previous of pool) {
    for (const r of [0, 0.5, 1]) {
      const picked = pickCompanionMessage("welcome", { welcome: previous }, r);
      assert.ok(pool.includes(picked));
      assert.notEqual(picked, previous);
    }
  }
  const first = pickCompanionMessage("clickIdle", {}, 0);
  const last = pickCompanionMessage("clickIdle", {}, 1);
  assert.equal(first, COMPANION_MESSAGES.clickIdle[0]);
  assert.equal(
    last,
    COMPANION_MESSAGES.clickIdle[COMPANION_MESSAGES.clickIdle.length - 1],
  );
});

test("shouldShowCompanionMessage respects Quiet Mode, manual clicks, and cooldowns", () => {
  const baseNow = 1_000_000;

  assert.equal(
    shouldShowCompanionMessage("welcome", {
      quietMode: true,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {},
    }),
    false,
  );
  assert.equal(
    shouldShowCompanionMessage("clickIdle", {
      quietMode: true,
      manual: true,
      now: baseNow,
      lastShownAtByCategory: { clickIdle: baseNow - 100 },
    }),
    true,
  );
  assert.equal(
    shouldShowCompanionMessage("welcome", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        welcome: baseNow - (COMPANION_TIMINGS.openGreetingCooldownMs - 1),
      },
    }),
    false,
  );
  assert.equal(
    shouldShowCompanionMessage("welcome", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        welcome: baseNow - COMPANION_TIMINGS.openGreetingCooldownMs,
      },
    }),
    true,
  );
  assert.equal(
    shouldShowCompanionMessage("openPaper", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        openPaper: baseNow - (COMPANION_TIMINGS.eventCooldownMs - 1),
      },
    }),
    false,
  );
  assert.equal(
    shouldShowCompanionMessage("openPaper", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        openPaper: baseNow - COMPANION_TIMINGS.eventCooldownMs,
      },
    }),
    true,
  );
  assert.equal(
    shouldShowCompanionMessage("returnIdle", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        returnIdle: baseNow - (COMPANION_TIMINGS.eventCooldownMs - 1),
      },
    }),
    false,
  );
  assert.equal(
    shouldShowCompanionMessage("startAsk", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        startAsk: baseNow - (COMPANION_TIMINGS.actionCooldownMs - 1),
      },
    }),
    false,
  );
  assert.equal(
    shouldShowCompanionMessage("startAsk", {
      quietMode: false,
      manual: false,
      now: baseNow,
      lastShownAtByCategory: {
        startAsk: baseNow - COMPANION_TIMINGS.actionCooldownMs,
      },
    }),
    true,
  );
});
