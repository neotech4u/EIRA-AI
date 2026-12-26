import test from "node:test";
import assert from "node:assert/strict";
import { AnthropicProvider } from "../../src/ai/anthropic";
import { GeminiProvider } from "../../src/ai/gemini";
import { MockProvider } from "../../src/ai/mock";
import { OpenAICompatibleProvider } from "../../src/ai/openaiCompatible";
import { OpenAIResponsesProvider } from "../../src/ai/openaiResponses";
import {
  ProviderError,
  type ProviderConfig,
  type StreamEvent,
} from "../../src/ai/types";
import { validateSchema, type JsonSchema } from "../../src/ai/json";

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

/** Replace global fetch for the duration of one test. */
function installFetch(
  handler: (call: CapturedCall, index: number) => Response | Promise<Response>,
) {
  const original = (globalThis as any).fetch;
  const calls: CapturedCall[] = [];
  (globalThis as any).fetch = async (input: any, init: any = {}) => {
    const url = typeof input === "string" ? input : String(input?.url ?? "");
    const headers: Record<string, string> = {};
    if (init.headers) {
      for (const [key, value] of Object.entries(init.headers)) {
        headers[key.toLowerCase()] = String(value);
      }
    }
    let body: any;
    if (typeof init.body === "string") {
      body = JSON.parse(init.body);
    }
    const call: CapturedCall = {
      url,
      method: String(init.method ?? "GET").toUpperCase(),
      headers,
      body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return {
    calls,
    restore: () => {
      (globalThis as any).fetch = original;
    },
  };
}

function sse(text: string, status = 200): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function collect(stream: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}

function textOf(events: StreamEvent[]): string {
  return events
    .filter((event): event is { type: "text"; delta: string } => event.type === "text")
    .map((event) => event.delta)
    .join("");
}

const messages = [
  { role: "system" as const, content: "Be careful." },
  { role: "user" as const, content: "What is this?" },
];

const resultSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["answer"],
  properties: { answer: { type: "number" } },
};

// ---------------------------------------------------------------------------
// OpenAI Responses API
// ---------------------------------------------------------------------------

const openaiConfig: ProviderConfig = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-test-key-1234567890",
  model: "gpt-test",
  maxOutputTokens: 1024,
};

test("OpenAI Responses: streams text deltas and sends a Responses request", async () => {
  const fetchMock = installFetch(() =>
    sse(
      [
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"world"}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Hello world"}]}]}}\n\n',
        "data: [DONE]\n\n",
      ].join(""),
    ),
  );
  try {
    const provider = new OpenAIResponsesProvider(openaiConfig, openaiConfig.baseUrl);
    const events = await collect(
      provider.streamChat({ messages, maxOutputTokens: 512 }),
    );
    assert.equal(textOf(events), "Hello world");
    const done = events.at(-1);
    assert.equal(done?.type, "done");
    assert.equal((done as any).finishReason, "completed");

    assert.equal(fetchMock.calls.length, 1);
    const call = fetchMock.calls[0];
    assert.equal(call.url, "https://api.openai.com/v1/responses");
    assert.equal(call.method, "POST");
    assert.equal(call.headers.authorization, "Bearer sk-test-key-1234567890");
    assert.equal(call.body.model, "gpt-test");
    assert.equal(call.body.stream, true);
    assert.equal(call.body.max_output_tokens, 512);
    assert.deepEqual(call.body.input, [
      { role: "system", content: "Be careful." },
      { role: "user", content: "What is this?" },
    ]);
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI Responses: falls back to the completed event when no deltas arrived", async () => {
  const fetchMock = installFetch(() =>
    sse(
      'data: {"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":"Full text"}]}]}}\n\n',
    ),
  );
  try {
    const provider = new OpenAIResponsesProvider(openaiConfig, openaiConfig.baseUrl);
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "Full text");
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI Responses: structured output uses json_schema format", async () => {
  const fetchMock = installFetch(() =>
    json({
      output: [
        { type: "message", content: [{ type: "output_text", text: '{"answer":42}' }] },
      ],
    }),
  );
  try {
    const provider = new OpenAIResponsesProvider(openaiConfig, openaiConfig.baseUrl);
    const result: any = await provider.generateStructured({
      system: "System prompt",
      user: "User prompt",
      schema: resultSchema,
      schemaName: "result",
      schemaDescription: "A result",
    });
    assert.deepEqual(result, { answer: 42 });
    const body = fetchMock.calls[0].body;
    assert.equal(body.text.format.type, "json_schema");
    assert.equal(body.text.format.name, "result");
    assert.equal(body.text.format.description, "A result");
    assert.deepEqual(body.text.format.schema, resultSchema);
    assert.equal(body.input[0].role, "system");
    assert.equal(body.input[1].content, "User prompt");
    assert.equal(body.stream, undefined);
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI Responses: testConnection calls GET /models with auth", async () => {
  const fetchMock = installFetch(() => json({ data: [] }));
  try {
    const provider = new OpenAIResponsesProvider(openaiConfig, openaiConfig.baseUrl);
    await provider.testConnection();
    assert.equal(fetchMock.calls[0].method, "GET");
    assert.equal(fetchMock.calls[0].url, "https://api.openai.com/v1/models");
    assert.equal(fetchMock.calls[0].headers.authorization, "Bearer sk-test-key-1234567890");
  } finally {
    fetchMock.restore();
  }
});

// ---------------------------------------------------------------------------
// OpenAI-compatible Chat Completions
// ---------------------------------------------------------------------------

const compatibleConfig: ProviderConfig = {
  provider: "compatible",
  baseUrl: "http://localhost:11434/v1",
  apiKey: "",
  model: "llama-test",
  maxOutputTokens: 1024,
  temperature: 0.2,
};

test("OpenAI-compatible: streams deltas, finish reason, and sends chat completions body", async () => {
  const fetchMock = installFetch(() =>
    sse(
      [
        'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n',
        "data: [DONE]\n\n",
      ].join(""),
    ),
  );
  try {
    const provider = new OpenAICompatibleProvider(compatibleConfig, compatibleConfig.baseUrl);
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "Hi there");
    assert.equal((events.at(-1) as any).finishReason, "stop");
    const call = fetchMock.calls[0];
    assert.equal(call.url, "http://localhost:11434/v1/chat/completions");
    assert.equal(call.body.model, "llama-test");
    assert.equal(call.body.stream, true);
    assert.equal(call.body.max_tokens, 1024);
    assert.equal(call.body.temperature, 0.2);
    assert.equal(call.headers.authorization, undefined);
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI-compatible: structured output retries without response_format on 400", async () => {
  const fetchMock = installFetch((call, index) => {
    if (index === 0) {
      assert.deepEqual(call.body.response_format, { type: "json_object" });
      return json({ error: { message: "response_format is not supported" } }, 400);
    }
    assert.equal(call.body.response_format, undefined);
    return json({
      choices: [{ message: { content: '```json\n{"answer":7}\n```' } }],
    });
  });
  try {
    const provider = new OpenAICompatibleProvider(compatibleConfig, compatibleConfig.baseUrl);
    const result = await provider.generateStructured({
      system: "System",
      user: "User",
      schema: resultSchema,
      schemaName: "result",
    });
    assert.deepEqual(result, { answer: 7 });
    assert.equal(fetchMock.calls.length, 2);
    const first = fetchMock.calls[0].body;
    assert.match(first.messages[0].content, /JSON Schema/);
    assert.match(first.messages[0].content, /"answer"/);
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI-compatible: keeps response_format when the server accepts it", async () => {
  const fetchMock = installFetch(() =>
    json({ choices: [{ message: { content: '{"answer":9}' } }] }),
  );
  try {
    const provider = new OpenAICompatibleProvider(compatibleConfig, compatibleConfig.baseUrl);
    const result = await provider.generateStructured({
      system: "S",
      user: "U",
      schema: resultSchema,
      schemaName: "result",
    });
    assert.deepEqual(result, { answer: 9 });
    assert.equal(fetchMock.calls.length, 1);
  } finally {
    fetchMock.restore();
  }
});

test("OpenAI-compatible: a 401 error is friendly and redacts the API key", async () => {
  const secret = "sk-secret-abcdefghijklmnop";
  const fetchMock = installFetch(() =>
    json(
      { error: { message: `Incorrect API key provided: ${secret}` } },
      401,
    ),
  );
  try {
    const provider = new OpenAICompatibleProvider(
      { ...compatibleConfig, apiKey: secret },
      compatibleConfig.baseUrl,
    );
    await assert.rejects(
      async () => {
        for await (const _event of provider.streamChat({ messages })) {
          // no events expected
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, "invalid_api_key");
        assert.equal(error.status, 401);
        assert.match(error.message, /rejected the API key \(401\)/);
        assert.doesNotMatch(error.message, new RegExp(secret));
        assert.match(error.message, /\[redacted\]/);
        return true;
      },
    );
  } finally {
    fetchMock.restore();
  }
});

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

const geminiConfig: ProviderConfig = {
  provider: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "AIza-test-key-1234567890",
  model: "gemini-2.5-flash",
  maxOutputTokens: 1024,
};

test("Gemini: streams candidate text with x-goog-api-key and systemInstruction", async () => {
  const fetchMock = installFetch(() =>
    sse(
      [
        'data: {"candidates":[{"content":{"parts":[{"text":"Gem"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"ini"}]},"finishReason":"STOP"}]}\n\n',
      ].join(""),
    ),
  );
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl);
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "Gemini");
    assert.equal((events.at(-1) as any).finishReason, "STOP");

    const call = fetchMock.calls[0];
    assert.equal(
      call.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    assert.equal(call.headers["x-goog-api-key"], "AIza-test-key-1234567890");
    assert.equal(call.body.systemInstruction.parts[0].text, "Be careful.");
    assert.deepEqual(call.body.contents, [
      { role: "user", parts: [{ text: "What is this?" }] },
    ]);
    assert.equal(call.body.generationConfig.maxOutputTokens, 1024);
  } finally {
    fetchMock.restore();
  }
});

test("Gemini: maps the assistant role to model in contents", async () => {
  const fetchMock = installFetch(() =>
    sse('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n'),
  );
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl);
    await collect(
      provider.streamChat({
        messages: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
          { role: "user", content: "Again" },
        ],
      }),
    );
    assert.deepEqual(
      fetchMock.calls[0].body.contents.map((c: any) => c.role),
      ["user", "model", "user"],
    );
  } finally {
    fetchMock.restore();
  }
});

test("Gemini: structured output uses responseSchema without unsupported keywords", async () => {
  const fetchMock = installFetch(() =>
    json({
      candidates: [{ content: { parts: [{ text: '{"answer":11}' }] } }],
    }),
  );
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl);
    const result = await provider.generateStructured({
      system: "System",
      user: "User",
      schema: resultSchema,
      schemaName: "result",
    });
    assert.deepEqual(result, { answer: 11 });
    const call = fetchMock.calls[0];
    assert.equal(
      call.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    );
    assert.equal(call.body.generationConfig.responseMimeType, "application/json");
    assert.equal(call.body.generationConfig.responseSchema.additionalProperties, undefined);
    assert.deepEqual(call.body.generationConfig.responseSchema.required, ["answer"]);
    assert.equal(call.body.systemInstruction.parts[0].text, "System");
  } finally {
    fetchMock.restore();
  }
});

test("Gemini: strips leading models/ prefix from model ID", async () => {
  const fetchMock = installFetch(() =>
    sse('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n'),
  );
  try {
    const provider = new GeminiProvider(
      { ...geminiConfig, model: "models/gemini-2.5-flash" },
      geminiConfig.baseUrl,
    );
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "ok");
    assert.equal(
      fetchMock.calls[0].url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
  } finally {
    fetchMock.restore();
  }
});

test("Gemini: falls back to non-streaming generateContent when SSE stalls", async () => {
  const fetchMock = installFetch((call) => {
    if (call.url.includes(":streamGenerateContent")) {
      return new Promise<Response>((_resolve, reject) => {
        // Wait until the stall timer aborts the request.
        const err = new Error("Aborted");
        err.name = "AbortError";
        setTimeout(() => reject(err), 35);
      });
    }
    return json({
      candidates: [
        {
          content: { parts: [{ text: "Fallback answer" }] },
          finishReason: "STOP",
        },
      ],
    });
  });
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl, {
      firstChunkTimeoutMs: 25,
    });
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "Fallback answer");
    assert.equal((events.at(-1) as any).finishReason, "STOP");
    assert.equal(fetchMock.calls.length, 2);
    assert.match(fetchMock.calls[0].url, /:streamGenerateContent\?alt=sse$/);
    assert.match(fetchMock.calls[1].url, /:generateContent$/);
  } finally {
    fetchMock.restore();
  }
});

test("Gemini: reports helpful errors for MAX_TOKENS empty output and blocked prompts", async () => {
  const fetchMock1 = installFetch(() =>
    sse(
      'data: {"candidates":[{"content":{"parts":[{"text":"thinking","thought":true}]},"finishReason":"MAX_TOKENS"}]}\n\n',
    ),
  );
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl);
    await assert.rejects(
      () => collect(provider.streamChat({ messages })),
      (error: unknown) =>
        error instanceof ProviderError &&
        error.code === "max_tokens_empty" &&
        /Maximum output tokens/i.test(error.message),
    );
  } finally {
    fetchMock1.restore();
  }

  const fetchMock2 = installFetch(() =>
    sse('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n'),
  );
  try {
    const provider = new GeminiProvider(geminiConfig, geminiConfig.baseUrl);
    await assert.rejects(
      () => collect(provider.streamChat({ messages })),
      (error: unknown) =>
        error instanceof ProviderError &&
        error.code === "blocked" &&
        /SAFETY/.test(error.message),
    );
  } finally {
    fetchMock2.restore();
  }
});

// ---------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------

const anthropicConfig: ProviderConfig = {
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com/v1",
  apiKey: "sk-ant-test-key-1234567890",
  model: "claude-test",
  maxOutputTokens: 1024,
};

test("Anthropic: streams text deltas and sends system separately", async () => {
  const fetchMock = installFetch(() =>
    sse(
      [
        'event: message_start\ndata: {"type":"message_start"}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":" says hi"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join(""),
    ),
  );
  try {
    const provider = new AnthropicProvider(anthropicConfig, anthropicConfig.baseUrl);
    const events = await collect(provider.streamChat({ messages }));
    assert.equal(textOf(events), "Claude says hi");
    assert.equal((events.at(-1) as any).finishReason, "end_turn");

    const call = fetchMock.calls[0];
    assert.equal(call.url, "https://api.anthropic.com/v1/messages");
    assert.equal(call.headers["x-api-key"], "sk-ant-test-key-1234567890");
    assert.equal(call.headers["anthropic-version"], "2023-06-01");
    assert.equal(call.body.system, "Be careful.");
    assert.deepEqual(call.body.messages, [{ role: "user", content: "What is this?" }]);
    assert.equal(call.body.stream, true);
    assert.equal(call.body.max_tokens, 1024);
  } finally {
    fetchMock.restore();
  }
});

test("Anthropic: stream error events surface as retryable ProviderError", async () => {
  const fetchMock = installFetch(() =>
    sse(
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ),
  );
  try {
    const provider = new AnthropicProvider(anthropicConfig, anthropicConfig.baseUrl);
    await assert.rejects(
      async () => {
        for await (const _event of provider.streamChat({ messages })) {
          // no events expected
        }
      },
      (error: unknown) => {
        assert.ok(error instanceof ProviderError);
        assert.equal(error.code, "stream_error");
        assert.equal(error.retryable, true);
        assert.match(error.message, /Overloaded/);
        return true;
      },
    );
  } finally {
    fetchMock.restore();
  }
});

test("Anthropic: structured output uses forced tool_choice and returns tool input", async () => {
  const fetchMock = installFetch(() =>
    json({
      content: [
        { type: "text", text: "ignored" },
        { type: "tool_use", name: "result", input: { answer: 5 } },
      ],
    }),
  );
  try {
    const provider = new AnthropicProvider(anthropicConfig, anthropicConfig.baseUrl);
    const result = await provider.generateStructured({
      system: "System",
      user: "User",
      schema: resultSchema,
      schemaName: "result",
      schemaDescription: "A result",
    });
    assert.deepEqual(result, { answer: 5 });
    const call = fetchMock.calls[0];
    assert.deepEqual(call.body.tool_choice, { type: "tool", name: "result" });
    assert.equal(call.body.tools[0].name, "result");
    assert.equal(call.body.tools[0].description, "A result");
    assert.deepEqual(call.body.tools[0].input_schema, resultSchema);
    assert.deepEqual(call.body.messages, [{ role: "user", content: "User" }]);
  } finally {
    fetchMock.restore();
  }
});

// ---------------------------------------------------------------------------
// Mock provider
// ---------------------------------------------------------------------------

test("Mock: streams a demo answer without network access", async () => {
  const provider = new MockProvider({
    provider: "mock",
    baseUrl: "",
    apiKey: "",
    model: "mock-model",
    maxOutputTokens: 256,
  });
  const events = await collect(
    provider.streamChat({ messages: [{ role: "user", content: "Hello?" }] }),
  );
  const text = textOf(events);
  assert.match(text, /Demo response/);
  assert.match(text, /Hello\?/);
  assert.equal((events.at(-1) as any).finishReason, "stop");
});

test("Mock: structured output conforms to the requested schema", async () => {
  const provider = new MockProvider({
    provider: "mock",
    baseUrl: "",
    apiKey: "",
    model: "mock-model",
    maxOutputTokens: 256,
  });
  const result = await provider.generateStructured({
    system: "S",
    user: "U",
    schema: resultSchema,
    schemaName: "result",
  });
  assert.deepEqual(validateSchema(result, resultSchema), []);
});

test("Mock: aborted requests reject with an aborted ProviderError", async () => {
  const provider = new MockProvider({
    provider: "mock",
    baseUrl: "",
    apiKey: "",
    model: "mock-model",
    maxOutputTokens: 256,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    async () => {
      for await (const _event of provider.streamChat({
        messages,
        signal: controller.signal,
      })) {
        // no events expected
      }
    },
    (error: unknown) => error instanceof ProviderError && error.code === "aborted",
  );
});

test("OpenAI Responses: yields first delta before stream closes and forwards temperature", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const fetchMock = installFetch(() => {
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl;
        ctrl.enqueue(
          encoder.encode(
            'data: {"type":"response.output_text.delta","delta":"first"}\n\n',
          ),
        );
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  try {
    const provider = new OpenAIResponsesProvider(openaiConfig, openaiConfig.baseUrl);
    const iterator = provider.streamChat({ messages, temperature: 0.3 });
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.deepEqual(first.value, { type: "text", delta: "first" });
    assert.equal(fetchMock.calls[0].body.temperature, 0.3);

    controller.enqueue(
      encoder.encode(
        'data: {"type":"response.output_text.delta","delta":" second"}\n\ndata: [DONE]\n\n',
      ),
    );
    controller.close();
    const second = await iterator.next();
    assert.deepEqual(second.value, { type: "text", delta: " second" });
    const done = await iterator.next();
    assert.equal(done.value?.type, "done");
  } finally {
    fetchMock.restore();
  }
});

test("Anthropic: drops leading assistant message and merges consecutive same-role messages", async () => {
  const fetchMock = installFetch(() =>
    sse('event: message_stop\ndata: {"type":"message_stop"}\n\n'),
  );
  try {
    const provider = new AnthropicProvider(anthropicConfig, anthropicConfig.baseUrl);
    await collect(
      provider.streamChat({
        messages: [
          { role: "assistant", content: "Ignored preamble" },
          { role: "user", content: "Part 1" },
          { role: "user", content: "Part 2" },
          { role: "assistant", content: "Reply" },
          { role: "user", content: "Follow-up" },
        ],
      }),
    );
    assert.deepEqual(fetchMock.calls[0].body.messages, [
      { role: "user", content: "Part 1\n\nPart 2" },
      { role: "assistant", content: "Reply" },
      { role: "user", content: "Follow-up" },
    ]);
  } finally {
    fetchMock.restore();
  }
});
