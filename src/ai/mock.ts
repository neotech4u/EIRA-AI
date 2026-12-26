import { scheduleTimeout } from "../utils/timers";
import type { JsonSchema } from "./json";
import {
  ProviderError,
  type AIProvider,
  type ProviderConfig,
  type StreamEvent,
  type StreamRequest,
  type StructuredRequest,
} from "./types";

function mockValue(schema: JsonSchema, key = ""): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return schema.enum[0];
  const lowerKey = key.toLowerCase();
  if (lowerKey.includes("confidence")) return 0.9;
  if (lowerKey.includes("reason")) return "Mock reason for demo purposes.";
  if (lowerKey.includes("path") || lowerKey.includes("collection")) return "Inbox";
  if (lowerKey.includes("tag")) return ["demo"];
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (schema.anyOf?.length) return mockValue(schema.anyOf[0], key);
  if (types.includes("null")) return null;
  switch (types[0]) {
    case "string":
      return "Mock value";
    case "number":
    case "integer":
      return 1;
    case "boolean":
      return false;
    case "array":
      return schema.items ? [mockValue(schema.items, key)] : [];
    case "object":
    default: {
      const object: Record<string, unknown> = {};
      for (const [childKey, childSchema] of Object.entries(schema.properties ?? {})) {
        object[childKey] = mockValue(childSchema, childKey);
      }
      return object;
    }
  }
}

export class MockProvider implements AIProvider {
  readonly id = "mock" as const;
  private readonly config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    if (request.signal?.aborted) {
      throw new ProviderError("Request cancelled.", { code: "aborted" });
    }
    const lastUser = [...request.messages]
      .reverse()
      .find((message) => message.role === "user");
    const scope = lastUser ? `your question ("${lastUser.content.slice(0, 120)}")` : "your request";
    const reply = [
      `**Demo response** — the Mock provider made no network request.\n\n`,
      `I received ${scope} along with ${Math.max(0, request.messages.length - 1)} prior message(s). `,
      "Configure a real provider (OpenAI, Gemini, Anthropic, or an OpenAI-compatible endpoint) in Settings to get a genuine answer grounded in your papers.\n\n",
      "When a real provider is active, answers will use only the context shown in the chips above the input box.",
    ].join("");
    const chunks = reply.match(/.{1,24}/gs) ?? [reply];
    for (const chunk of chunks) {
      if (request.signal?.aborted) {
        throw new ProviderError("Request cancelled.", { code: "aborted" });
      }
      await new Promise<void>((resolve) => {
        const handle = scheduleTimeout(resolve, 12);
        if (handle === null) resolve();
      });
      yield { type: "text", delta: chunk };
    }
    yield { type: "done", finishReason: "stop" };
  }

  async generateStructured(request: StructuredRequest): Promise<unknown> {
    if (request.signal?.aborted) {
      throw new ProviderError("Request cancelled.", { code: "aborted" });
    }
    return mockValue(request.schema);
  }

  async testConnection(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new ProviderError("Request cancelled.", { code: "aborted" });
    }
    if (!this.config.model) {
      throw new ProviderError("Enter a model ID (for Mock, any placeholder works).", {
        code: "missing_model",
      });
    }
  }
}
