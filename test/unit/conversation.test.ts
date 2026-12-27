import test from "node:test";
import assert from "node:assert/strict";
import {
  QUICK_ACTIONS,
  deriveConversationTitle,
  makeConversationId,
  parseConversationRecord,
  sanitizeConversationId,
  sortConversationSummaries,
  summarizeConversation,
  trimConversationMessages,
  type ConversationRecord,
  type StoredMessage,
} from "../../src/core/conversation";
import type { ContextChip } from "../../src/core/prompt";

function makeChip(title: string): ContextChip {
  return {
    id: "chip-1",
    kind: "paper",
    sourceLabel: title,
    paper: {
      itemKey: "ABC12345",
      title,
      creators: ["Doe, Jane"],
      year: "2026",
      itemType: "journalArticle",
      abstract: "",
      tags: [],
    },
  };
}

test("sanitizeConversationId accepts safe IDs and rejects traversal or invalid input", () => {
  assert.equal(sanitizeConversationId("chat-abc123_def"), "chat-abc123_def");
  assert.equal(sanitizeConversationId(makeConversationId()) !== null, true);
  assert.equal(sanitizeConversationId("../secret"), null);
  assert.equal(sanitizeConversationId("a/b"), null);
  assert.equal(sanitizeConversationId("with space"), null);
  assert.equal(sanitizeConversationId(""), null);
  assert.equal(sanitizeConversationId("a".repeat(81)), null);
});

test("deriveConversationTitle uses first user message, chip fallback, and truncation", () => {
  const userMsg: StoredMessage = {
    id: "u1",
    role: "user",
    content: "  Explain   the   main\nfinding  ",
    createdAt: 1,
  };
  assert.equal(deriveConversationTitle([userMsg], []), "Explain the main finding");
  assert.equal(
    deriveConversationTitle([], [makeChip("Attention Is All You Need")]),
    "Attention Is All You Need",
  );
  assert.equal(deriveConversationTitle([], []), "New chat");

  const longMsg: StoredMessage = {
    id: "u2",
    role: "user",
    content: "A".repeat(80),
    createdAt: 1,
  };
  const title = deriveConversationTitle([longMsg], []);
  assert.equal(title.endsWith("…"), true);
  assert.ok(title.length <= 58);
});

test("parseConversationRecord validates round-trip and drops malformed entries", () => {
  const record: ConversationRecord = {
    version: 1,
    id: "chat-valid-1",
    title: "Saved Thread",
    createdAt: 1000,
    updatedAt: 2000,
    messages: [
      {
        id: "m1",
        role: "user",
        content: "What is X?",
        createdAt: 1000,
        contextLabels: ["S1"],
      },
      {
        id: "m2",
        role: "assistant",
        content: "X is Y.",
        createdAt: 1500,
      },
    ],
    chips: [makeChip("Paper One")],
  };

  assert.deepEqual(parseConversationRecord(record), record);
  assert.equal(parseConversationRecord(null), null);
  assert.equal(parseConversationRecord("bad"), null);
  assert.equal(parseConversationRecord({ id: "../evil" }), null);

  const partial = parseConversationRecord({
    id: "chat-clean",
    messages: [
      { role: "user", content: "Hello" },
      { role: "system", content: "Dropped" },
      { role: "assistant", content: 123 },
      null,
    ],
    chips: [makeChip("Valid"), { kind: "paper" }, null],
  });
  assert.ok(partial);
  assert.equal(partial.messages.length, 1);
  assert.equal(partial.messages[0].content, "Hello");
  assert.equal(partial.chips.length, 1);
  assert.equal(partial.title, "Hello");
});

test("sortConversationSummaries orders newest updatedAt first without mutating input", () => {
  const base: ConversationRecord = {
    version: 1,
    id: "chat-a",
    title: "A",
    createdAt: 10,
    updatedAt: 10,
    messages: [],
    chips: [],
  };
  const s1 = summarizeConversation({ ...base, id: "chat-1", updatedAt: 100 });
  const s2 = summarizeConversation({ ...base, id: "chat-2", updatedAt: 300 });
  const s3 = summarizeConversation({ ...base, id: "chat-3", updatedAt: 200 });
  const input = [s1, s2, s3];
  const sorted = sortConversationSummaries(input);

  assert.deepEqual(
    sorted.map((s) => s.id),
    ["chat-2", "chat-3", "chat-1"],
  );
  assert.deepEqual(
    input.map((s) => s.id),
    ["chat-1", "chat-2", "chat-3"],
  );
});

test("trimConversationMessages keeps the most recent messages", () => {
  const msgs: StoredMessage[] = Array.from({ length: 5 }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? "user" : "assistant",
    content: `msg ${i}`,
    createdAt: i,
  }));
  assert.deepEqual(
    trimConversationMessages(msgs, 3).map((m) => m.id),
    ["m2", "m3", "m4"],
  );
  assert.equal(trimConversationMessages(msgs, 10).length, 5);
});

test("QUICK_ACTIONS exposes non-empty unique actions", () => {
  assert.ok(QUICK_ACTIONS.length >= 5);
  const ids = new Set(QUICK_ACTIONS.map((a) => a.id));
  assert.equal(ids.size, QUICK_ACTIONS.length);
  for (const action of QUICK_ACTIONS) {
    assert.ok(action.label.trim().length > 0);
    assert.ok(action.prompt.trim().length > 0);
  }
});
