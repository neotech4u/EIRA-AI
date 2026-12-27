import type { ContextChip } from "./prompt";

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  error?: boolean;
  stopped?: boolean;
  contextLabels?: string[];
}

export interface ConversationRecord {
  version: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  chips: ContextChip[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  chipCount: number;
}

export interface QuickAction {
  id: string;
  label: string;
  prompt: string;
}

export const QUICK_ACTIONS: QuickAction[] = [
  {
    id: "explain",
    label: "Explain",
    prompt:
      "Explain this clearly in plain language, step by step, grounded in the attached sources.",
  },
  {
    id: "summarize",
    label: "Summarize",
    prompt:
      "Summarize the main points and key takeaways concisely from the attached sources.",
  },
  {
    id: "findings",
    label: "Key findings",
    prompt:
      "List the key findings, evidence, and notable numbers reported in the attached sources.",
  },
  {
    id: "define",
    label: "Define terms",
    prompt:
      "Define the key technical terms, acronyms, and notation used in the attached sources.",
  },
  {
    id: "critique",
    label: "Critique methodology",
    prompt:
      "Critique the methodology, assumptions, and limitations described in the attached sources.",
  },
];

export const MAX_CONVERSATION_MESSAGES = 100;
export const MAX_CONVERSATIONS = 50;

export function makeConversationId(): string {
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Validate a conversation ID before turning it into a filename. */
export function sanitizeConversationId(raw: string): string | null {
  const value = String(raw ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(value)) {
    return null;
  }
  return value;
}

export function deriveConversationTitle(
  messages: StoredMessage[],
  chips: ContextChip[],
): string {
  const firstUser = messages.find(
    (msg) => msg.role === "user" && msg.content.trim().length > 0,
  );
  const raw =
    firstUser?.content ??
    chips.find((chip) => chip.paper?.title)?.paper.title ??
    "";
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "New chat";
  }
  return singleLine.length > 60
    ? `${singleLine.slice(0, 57).trimEnd()}…`
    : singleLine;
}

export function summarizeConversation(
  record: ConversationRecord,
): ConversationSummary {
  return {
    id: record.id,
    title: record.title || deriveConversationTitle(record.messages, record.chips),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    chipCount: record.chips.length,
  };
}

export function sortConversationSummaries(
  summaries: ConversationSummary[],
): ConversationSummary[] {
  return [...summaries].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function trimConversationMessages(
  messages: StoredMessage[],
  maxMessages = MAX_CONVERSATION_MESSAGES,
): StoredMessage[] {
  if (messages.length <= maxMessages) {
    return messages;
  }
  return messages.slice(messages.length - maxMessages);
}

/** Safely validate parsed JSON into a ConversationRecord (or null if corrupt). */
export function parseConversationRecord(
  raw: unknown,
): ConversationRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeConversationId(String(obj.id ?? ""));
  if (!id) return null;
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : Date.now();
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : createdAt;
  const messages: StoredMessage[] = Array.isArray(obj.messages)
    ? obj.messages
        .filter(
          (entry): entry is Record<string, unknown> =>
            Boolean(entry) &&
            typeof entry === "object" &&
            ((entry as any).role === "user" ||
              (entry as any).role === "assistant") &&
            typeof (entry as any).content === "string",
        )
        .map((entry) => ({
          id:
            typeof entry.id === "string" && entry.id
              ? entry.id
              : `msg-${Math.random().toString(36).slice(2, 8)}`,
          role: entry.role as "user" | "assistant",
          content: String(entry.content),
          createdAt:
            typeof entry.createdAt === "number" &&
            Number.isFinite(entry.createdAt)
              ? entry.createdAt
              : updatedAt,
          ...(entry.error ? { error: true } : {}),
          ...(entry.stopped ? { stopped: true } : {}),
          ...(Array.isArray(entry.contextLabels)
            ? {
                contextLabels: entry.contextLabels
                  .map((label) => String(label))
                  .filter(Boolean),
              }
            : {}),
        }))
    : [];
  const chips: ContextChip[] = Array.isArray(obj.chips)
    ? (obj.chips.filter(
        (chip) =>
          chip &&
          typeof chip === "object" &&
          ((chip as any).kind === "selection" ||
            (chip as any).kind === "paper") &&
          (chip as any).paper &&
          typeof (chip as any).paper === "object",
      ) as ContextChip[])
    : [];
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim().slice(0, 80)
      : deriveConversationTitle(messages, chips);
  return {
    version: 1,
    id,
    title,
    createdAt,
    updatedAt,
    messages: trimConversationMessages(messages),
    chips: chips.slice(0, 9),
  };
}
