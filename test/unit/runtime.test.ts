import test from "node:test";
import assert from "node:assert/strict";
import { isAbortError } from "../../src/ai/types";
import { createAbortController } from "../../src/utils/runtime";

test("createAbortController falls back cleanly when global AbortController is missing", () => {
  const original = (globalThis as any).AbortController;
  delete (globalThis as any).AbortController;
  try {
    const controller = createAbortController();
    let fired = false;
    controller.signal.addEventListener("abort", () => {
      fired = true;
    });
    assert.equal(controller.signal.aborted, false);
    controller.abort();
    assert.equal(controller.signal.aborted, true);
    assert.equal(fired, true);
  } finally {
    (globalThis as any).AbortController = original;
  }
});

test("isAbortError recognizes cross-realm AbortError objects without DOMException", () => {
  assert.equal(isAbortError({ name: "AbortError" }), true);
  assert.equal(isAbortError(new Error("Request aborted by user")), true);
  assert.equal(isAbortError(new Error("Network down")), false);
  assert.equal(isAbortError(null), false);
});
