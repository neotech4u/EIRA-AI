export type CompanionState =
  | "idle"
  | "reading"
  | "thinking"
  | "working"
  | "organizing"
  | "discovering"
  | "success"
  | "error"
  | "sleeping";

export const COMPANION_STATES: readonly CompanionState[] = [
  "idle",
  "reading",
  "thinking",
  "working",
  "organizing",
  "discovering",
  "success",
  "error",
  "sleeping",
];

export interface CompanionMeta {
  statusText: string;
  ariaLabel: string;
  asset: string;
  badge: string;
}

export const COMPANION_META: Record<CompanionState, CompanionMeta> = {
  idle: {
    statusText: "Ready",
    ariaLabel: "EIRA AI is ready",
    asset: "companion.png",
    badge: "",
  },
  reading: {
    statusText: "Reading",
    ariaLabel: "EIRA AI is reading along with you",
    asset: "companion-reading.png",
    badge: "",
  },
  thinking: {
    statusText: "Thinking…",
    ariaLabel: "EIRA AI is thinking",
    asset: "companion-thinking.png",
    badge: "dots",
  },
  working: {
    statusText: "Working…",
    ariaLabel: "EIRA AI is generating a response",
    asset: "companion-working.png",
    badge: "",
  },
  organizing: {
    statusText: "Organizing…",
    ariaLabel: "EIRA AI is organizing your library",
    asset: "companion-working.png",
    badge: "layers",
  },
  discovering: {
    statusText: "Searching…",
    ariaLabel: "EIRA AI is discovering papers",
    asset: "companion-discovering.png",
    badge: "",
  },
  success: {
    statusText: "Done",
    ariaLabel: "EIRA AI completed the task",
    asset: "companion-success.png",
    badge: "",
  },
  error: {
    statusText: "Needs attention",
    ariaLabel: "EIRA AI encountered an error",
    asset: "companion-error.png",
    badge: "",
  },
  sleeping: {
    statusText: "Resting",
    ariaLabel: "EIRA AI is resting",
    asset: "companion-sleeping.png",
    badge: "",
  },
};

export const COMPANION_TIMINGS = {
  successMs: 2400,
  errorMs: 3600,
  selectionThinkingMs: 2600,
  sleepAfterMs: 5 * 60 * 1000,
  messageMs: 4200,
  eventCooldownMs: 25_000,
  actionCooldownMs: 8_000,
  openGreetingCooldownMs: 10 * 60 * 1000,
} as const;

export type CompanionMessageCategory =
  | "welcome"
  | "sessionStart"
  | "returnIdle"
  | "openPaper"
  | "selectPassage"
  | "startAsk"
  | "completeAnswer"
  | "organizing"
  | "discovering"
  | "noteSaved"
  | "error"
  | "focusStart"
  | "focusComplete"
  | "shortBreakStart"
  | "longBreakStart"
  | "breakComplete"
  | "clickIdle"
  | "clickBusy";

/**
 * Centralized, local-only phrases for EIRA's restrained personality.
 * Routine greetings never call any AI API.
 */
export const COMPANION_MESSAGES: Record<
  CompanionMessageCategory,
  readonly string[]
> = {
  welcome: [
    "Welcome back! Ready to explore some research?",
    "Let's make progress on your research today.",
    "I am ready when you are.",
  ],
  sessionStart: [
    "Let's make progress on your research today.",
    "Off to a good start. I'm right here if you need me.",
  ],
  returnIdle: [
    "Welcome back! Ready to continue?",
    "Good to see you again. I'm ready when you are.",
  ],
  openPaper: [
    "Let's explore this paper.",
    "Interesting paper! What would you like to explore?",
    "Ready whenever you want to unpack this.",
  ],
  selectPassage: [
    "Interesting section!",
    "Good passage to examine.",
    "Got it — ready for your question.",
  ],
  startAsk: [
    "Let me think about that.",
    "Looking closely at your sources…",
    "On it — checking the details.",
  ],
  completeAnswer: [
    "Here is what I found.",
    "Done! Let me know if you want to dig deeper.",
    "All set — hope that helps.",
  ],
  organizing: [
    "Let's tidy up your library.",
    "Reviewing folders and tags for you.",
  ],
  discovering: [
    "Let's find some relevant studies.",
    "Searching open scholarly databases…",
  ],
  noteSaved: [
    "Saved to your research notes!",
    "Added cleanly to your Zotero notes.",
  ],
  error: [
    "Something went wrong. Let's try again.",
    "Hit a snag — check the message and retry.",
  ],
  focusStart: [
    "Another focused session begins!",
    "Focus mode on — you've got this.",
  ],
  focusComplete: [
    "Well done! Time for a short break.",
    "Focus session complete! Great work.",
    "Nice focus block — ready for a quick break?",
  ],
  shortBreakStart: [
    "Take a moment to recharge.",
    "Short break started — relax your eyes.",
  ],
  longBreakStart: [
    "Great stretch of focus! Enjoy a longer break.",
    "Long break started — step back and recharge.",
  ],
  breakComplete: [
    "Ready to get back to research?",
    "Break's over — ready when you are!",
  ],
  clickIdle: [
    "I am ready when you are.",
    "Select a passage or ask a question anytime.",
    "Let's make progress on your research today.",
    "Need a quick summary or critique?",
  ],
  clickBusy: [
    "Still working on your request…",
    "Hang tight — wrapping this up.",
    "Making progress right now.",
  ],
};

/**
 * Pick a predefined phrase for a category without repeating the immediately
 * previous message whenever multiple phrases exist.
 */
export function pickCompanionMessage(
  category: CompanionMessageCategory,
  lastMessageByCategory: Partial<Record<CompanionMessageCategory, string>>,
  randomValue = Math.random(),
): string {
  const pool = COMPANION_MESSAGES[category];
  if (!pool.length) return "";
  if (pool.length === 1) return pool[0];
  const last = lastMessageByCategory[category];
  const candidates = pool.filter((phrase) => phrase !== last);
  const clamped = Math.max(0, Math.min(0.999999, randomValue));
  return candidates[Math.floor(clamped * candidates.length)];
}

/**
 * Decide whether a companion message should appear given Quiet Mode and
 * per-category cooldowns so normal navigation never spams the user.
 */
export function shouldShowCompanionMessage(
  category: CompanionMessageCategory,
  options: {
    quietMode: boolean;
    manual: boolean;
    now: number;
    lastShownAtByCategory: Partial<Record<CompanionMessageCategory, number>>;
  },
): boolean {
  if (options.manual) return true;
  if (options.quietMode) return false;
  const lastAt = options.lastShownAtByCategory[category];
  if (typeof lastAt !== "number" || !Number.isFinite(lastAt)) {
    return true;
  }
  const elapsed = options.now - lastAt;
  if (category === "welcome") {
    return elapsed >= COMPANION_TIMINGS.openGreetingCooldownMs;
  }
  if (category === "openPaper") {
    return elapsed >= COMPANION_TIMINGS.eventCooldownMs;
  }
  if (category === "returnIdle") {
    return elapsed >= COMPANION_TIMINGS.eventCooldownMs;
  }
  return elapsed >= COMPANION_TIMINGS.actionCooldownMs;
}

export interface CompanionSignals {
  isReading: boolean;
  isSelectingText: boolean;
  isAddingContext: boolean;
  isThinking: boolean;
  isWorking: boolean;
  isOrganizing: boolean;
  isDiscovering: boolean;
  isFocusing: boolean;
  isOnBreak: boolean;
  breakKind: "shortBreak" | "longBreak" | null;
  transient: "success" | "error" | null;
  isSleeping: boolean;
}

export function createInitialCompanionSignals(): CompanionSignals {
  return {
    isReading: false,
    isSelectingText: false,
    isAddingContext: false,
    isThinking: false,
    isWorking: false,
    isOrganizing: false,
    isDiscovering: false,
    isFocusing: false,
    isOnBreak: false,
    breakKind: null,
    transient: null,
    isSleeping: false,
  };
}

/**
 * Pure priority resolver mapping real application signals to a single
 * companion state so animation conditions never scatter across components.
 */
export function resolveCompanionState(
  signals: CompanionSignals,
): CompanionState {
  if (signals.isOrganizing) return "organizing";
  if (signals.isDiscovering) return "discovering";
  if (signals.isWorking) return "working";
  if (
    signals.isThinking ||
    signals.isSelectingText ||
    signals.isAddingContext
  ) {
    return "thinking";
  }
  if (signals.transient === "error") return "error";
  if (signals.transient === "success") return "success";
  if (signals.isFocusing) return "working";
  if (signals.isOnBreak) {
    return signals.breakKind === "longBreak" ? "sleeping" : "idle";
  }
  if (signals.isReading) return "reading";
  if (signals.isSleeping) return "sleeping";
  return "idle";
}
