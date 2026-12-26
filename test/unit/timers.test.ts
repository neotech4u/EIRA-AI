import test from "node:test";
import assert from "node:assert/strict";
import { withTimeout } from "../../src/utils/timers";

test("withTimeout resolves when promise finishes in time", async () => {
  const value = await withTimeout(Promise.resolve("ok"), 200, "timed out");
  assert.equal(value, "ok");
});

test("withTimeout rejects with TimeoutError when promise hangs", async () => {
  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 25, "Lookup timed out"),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "TimeoutError" &&
      /Lookup timed out/.test(error.message),
  );
});
