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
} as const;

export interface CompanionSignals {
  isReading: boolean;
  isSelectingText: boolean;
  isAddingContext: boolean;
  isThinking: boolean;
  isWorking: boolean;
  isOrganizing: boolean;
  isDiscovering: boolean;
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
  if (signals.isReading) return "reading";
  if (signals.isSleeping) return "sleeping";
  return "idle";
}
