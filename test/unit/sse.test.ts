import test from "node:test";
import assert from "node:assert/strict";
import { iterateSSE, readSSE, SSEDecoder, type SSEMessage } from "../../src/ai/sse";

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("SSEDecoder reassembles an event split across chunks", () => {
  const decoder = new SSEDecoder();
  const out: SSEMessage[] = [];
  out.push(...decoder.push("event: message\nda"));
  out.push(...decoder.push("ta: hel"));
  out.push(...decoder.push("lo\n\n"));
  assert.deepEqual(out, [{ event: "message", data: "hello" }]);
});

test("SSEDecoder handles CRLF split exactly at the chunk boundary", () => {
  const decoder = new SSEDecoder();
  const out: SSEMessage[] = [];
  out.push(...decoder.push("data: one\r"));
  assert.deepEqual(out, []);
  out.push(...decoder.push("\ndata: two\r\n\r\n"));
  assert.deepEqual(out, [{ data: "one\ntwo" }]);
});

test("SSEDecoder joins multiple data lines and ignores comments", () => {
  const decoder = new SSEDecoder();
  const out = decoder.push(": keep-alive\n\ndata: line 1\ndata: line 2\n\n");
  assert.deepEqual(out, [{ data: "line 1\nline 2" }]);
});

test("SSEDecoder ignores blank events and fields without a value", () => {
  const decoder = new SSEDecoder();
  assert.deepEqual(decoder.push("\n\n\n"), []);
  assert.deepEqual(decoder.push("event: ping\n\n"), []);
  assert.deepEqual(decoder.push("data\n\n"), [{ data: "" }]);
});

test("SSEDecoder flush emits an unterminated trailing event", () => {
  const decoder = new SSEDecoder();
  assert.deepEqual(decoder.push("data: last"), []);
  assert.deepEqual(decoder.flush(), [{ data: "last" }]);
});

test("readSSE decodes a stream with split UTF-8 and split events", async () => {
  const payload = 'data: {"text":"héllo ✓"}\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(payload);
  // Deliberately cut inside a multi-byte character and inside an event.
  const first = bytes.slice(0, 17);
  const second = bytes.slice(17, 31);
  const third = bytes.slice(31);
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        controller.enqueue(second);
        controller.enqueue(third);
        controller.close();
      },
    }),
    { status: 200 },
  );
  const messages: SSEMessage[] = [];
  await readSSE(response, (message) => messages.push(message));
  assert.equal(messages.length, 2);
  assert.equal(JSON.parse(messages[0].data).text, "héllo ✓");
  assert.equal(messages[1].data, "[DONE]");
});

test("readSSE emits events that only arrive with the final chunk", async () => {
  const messages: SSEMessage[] = [];
  await readSSE(streamResponse(["data: a\n\n", "data: b"]), (m) =>
    messages.push(m),
  );
  assert.deepEqual(
    messages.map((m) => m.data),
    ["a", "b"],
  );
});

test("readSSE rejects a response without a body stream", async () => {
  const response = new Response(null, { status: 200 });
  await assert.rejects(
    () => readSSE(response, () => {}),
    /empty response stream/i,
  );
});

test("iterateSSE yields messages before stream ends and cancels on early exit", async () => {
  let cancelled = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      ctrl.enqueue(encoder.encode("data: one\n\n"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const iterator = iterateSSE(new Response(stream, { status: 200 }));
  const first = await iterator.next();
  assert.deepEqual(first.value, { data: "one" });
  controller.enqueue(encoder.encode("data: two\n\n"));
  const second = await iterator.next();
  assert.deepEqual(second.value, { data: "two" });
  await iterator.return(undefined);
  assert.equal(cancelled, true);
});
