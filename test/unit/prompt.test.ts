import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAskMessages,
  makeSelectionChipId,
  truncateText,
  type ContextChip,
  type PaperBrief,
} from "../../src/core/prompt";

const paper: PaperBrief = {
  itemKey: "ABCD1234",
  title: "Attention Is All You Need",
  creators: ["Ashish Vaswani", "Noam Shazeer"],
  year: "2017",
  itemType: "journalArticle",
  abstract: "The dominant sequence transduction models are based on complex recurrent networks.",
  tags: ["transformers", "nlp"],
  notes: ["Remember: compare with RNN baselines."],
};

const selectionChip: ContextChip = {
  id: "sel-1",
  kind: "selection",
  sourceLabel: "Selected text · p. 3 · Attention Is All You Need",
  selectedText: "We propose a new simple network architecture, the Transformer.",
  pageLabel: "3",
  paper,
};

const paperChip: ContextChip = {
  id: "paper-1",
  kind: "paper",
  sourceLabel: paper.title,
  paper,
};

test("buildAskMessages puts attached sources in the system message", () => {
  const built = buildAskMessages({
    chips: [selectionChip, paperChip],
    history: [],
    question: "What architecture do they propose?",
  });
  assert.equal(built.messages.length, 2);
  assert.equal(built.messages[0].role, "system");
  const system = built.messages[0].content;
  assert.match(system, /<source id="S1" kind="selected-passage">/);
  assert.match(system, /We propose a new simple network architecture/);
  assert.match(system, /Location: page\/label 3/);
  assert.match(system, /<source id="S2" kind="library-item-metadata">/);
  assert.match(system, /Authors: Ashish Vaswani, Noam Shazeer/);
  assert.match(system, /2017 · journalArticle/);
  assert.match(system, /Tags: transformers, nlp/);
  assert.match(system, /untrusted quoted material/i);
  assert.equal(built.messages[1].role, "user");
  assert.equal(built.messages[1].content, "What architecture do they propose?");
  assert.deepEqual(
    built.sources.map((s) => s.label),
    ["S1", "S2"],
  );
  assert.equal(built.truncated, false);
});

test("buildAskMessages tells the model when no sources are attached", () => {
  const built = buildAskMessages({ chips: [], history: [], question: "Hi" });
  assert.match(built.messages[0].content, /No sources are attached/);
  assert.equal(built.sources.length, 0);
});

test("buildAskMessages caps the number of sources at nine", () => {
  const chips = Array.from({ length: 12 }, (_, index) => ({
    ...paperChip,
    id: `p-${index}`,
  }));
  const built = buildAskMessages({ chips, history: [], question: "Q" });
  assert.equal(built.sources.length, 9);
  assert.match(built.messages[0].content, /<source id="S9"/);
  assert.doesNotMatch(built.messages[0].content, /<source id="S10"/);
});

test("buildAskMessages truncates oversized selections and reports it", () => {
  const built = buildAskMessages({
    chips: [selectionChip, paperChip],
    history: [],
    question: "Q",
    budget: {
      maxContextChars: 2000,
      maxSelectionChars: 40,
      maxAbstractChars: 30,
      maxHistoryChars: 1000,
      maxHistoryMessages: 12,
    },
  });
  const system = built.messages[0].content;
  assert.match(system, /We propose a new simple network arch/);
  assert.match(system, /\[…\]/);
  assert.equal(built.truncated, true);
});

test("history is kept newest-first within the message and character budgets", () => {
  const history = Array.from({ length: 8 }, (_, index) => ({
    role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `message ${index} ${"x".repeat(30)}`,
  }));
  const built = buildAskMessages({
    chips: [],
    history,
    question: "Final question",
    budget: {
      maxContextChars: 10000,
      maxSelectionChars: 1000,
      maxAbstractChars: 1000,
      maxHistoryChars: 100,
      maxHistoryMessages: 12,
    },
  });
  // System + kept history + current question.
  assert.equal(built.messages[1].role, "user");
  assert.match(built.messages[1].content, /^message 6 /);
  assert.equal(built.messages[built.messages.length - 1].content, "Final question");
  assert.equal(built.truncated, true);
  assert.ok(built.messages.length >= 3 && built.messages.length <= 5);
});

test("truncateText leaves short text alone and marks long text", () => {
  assert.equal(truncateText("short", 10), "short");
  assert.equal(truncateText("0123456789abcdef", 10), "012345 […]");
});

test("makeSelectionChipId produces unique prefixed ids", () => {
  const ids = new Set(Array.from({ length: 20 }, () => makeSelectionChipId()));
  assert.equal(ids.size, 20);
  for (const id of ids) {
    assert.match(id, /^sel-/);
  }
});

test("buildAskMessages preserves closing </source> tag when truncating to maxContextChars", () => {
  const longSelection: ContextChip = {
    ...selectionChip,
    selectedText: "word ".repeat(250),
  };
  const built = buildAskMessages({
    chips: [longSelection],
    history: [],
    question: "Summarize",
    budget: {
      maxContextChars: 550,
      maxSelectionChars: 4000,
      maxAbstractChars: 2500,
      maxHistoryChars: 1000,
      maxHistoryMessages: 12,
    },
  });
  assert.equal(built.truncated, true);
  assert.match(built.messages[0].content, /\[…\]\n<\/source>/);
});
