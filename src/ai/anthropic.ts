import {
  ProviderError,
  resolveMaxTokens,
  type AIProvider,
  type ProviderConfig,
  type StreamEvent,
  type StreamRequest,
  type StructuredRequest,
} from "./types";
import {
  ensureOk,
  parseSseJson,
  postJson,
  readJsonBody,
  requestGet,
} from "./http";
import { readSSE } from "./sse";
import { extractJson } from "./json";
import { networkError } from "./errors";

const LABEL = "Anthropic";
const ANTHROPIC_VERSION = "2023-06-01";

function authHeaders(apiKey: string): Record<string, string> {
  return {
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
  };
}

function splitMessages(messages: StreamRequest["messages"]): {
  system: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
} {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  return {
    system,
    messages: messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: message.content,
      })),
  };
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (block && typeof block === "object" && block.type === "text") {
      text += typeof block.text === "string" ? block.text : "";
    }
  }
  return text;
}

export class AnthropicProvider implements AIProvider {
  readonly id = "anthropic" as const;
  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig, baseUrl: string) {
    this.config = config;
    this.baseUrl = baseUrl;
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const { system, messages } = splitMessages(request.messages);
    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
      messages,
      stream: true,
    };
    if (system) {
      body.system = system;
    }
    const temperature = request.temperature ?? this.config.temperature;
    if (temperature !== undefined) {
      body.temperature = temperature;
    }

    const response = await postJson(
      `${this.baseUrl}/messages`,
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);

    const events: StreamEvent[] = [];
    let finished = false;
    let finishReason: string | undefined;

    try {
      await readSSE(response, (message) => {
        if (finished || message.data.trim() === "[DONE]") return;
        let payload: Record<string, any>;
        try {
          payload = parseSseJson(message.data, LABEL);
        } catch {
          return;
        }
        const type = payload.type ?? message.event;
        switch (type) {
          case "content_block_delta": {
            if (payload.delta?.type === "text_delta") {
              const delta = typeof payload.delta.text === "string" ? payload.delta.text : "";
              if (delta) {
                events.push({ type: "text", delta });
              }
            }
            break;
          }
          case "message_delta": {
            if (payload.delta?.stop_reason) {
              finishReason = String(payload.delta.stop_reason);
            }
            break;
          }
          case "message_stop": {
            finished = true;
            break;
          }
          case "error": {
            throw new ProviderError(
              payload.error?.message ?? "Anthropic reported a stream error.",
              {
                code: "stream_error",
                retryable:
                  payload.error?.type === "rate_limit_error" ||
                  payload.error?.type === "overloaded_error" ||
                  payload.error?.type === "api_error",
              },
            );
          }
          default:
            break;
        }
      });
    } catch (error) {
      throw networkError(LABEL, error);
    }

    for (const event of events) {
      yield event;
    }
    yield { type: "done", finishReason };
  }

  async generateStructured(request: StructuredRequest): Promise<unknown> {
    const body = {
      model: this.config.model,
      max_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
      system: request.system,
      messages: [{ role: "user", content: request.user }],
      tools: [
        {
          name: request.schemaName,
          description:
            request.schemaDescription ?? "Return the requested structured result.",
          input_schema: request.schema,
        },
      ],
      tool_choice: { type: "tool", name: request.schemaName },
    };
    const response = await postJson(
      `${this.baseUrl}/messages`,
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);
    const payload = await readJsonBody(response, LABEL, this.config.apiKey);
    const content = Array.isArray(payload.content) ? payload.content : [];
    for (const block of content) {
      if (
        block &&
        typeof block === "object" &&
        block.type === "tool_use" &&
        block.name === request.schemaName &&
        block.input !== undefined
      ) {
        return block.input;
      }
    }
    // Some gateways ignore tool_choice and return JSON as text instead.
    const text = textFromContent(content);
    if (text) {
      return extractJson(text);
    }
    throw new ProviderError("Anthropic returned no structured output.", {
      code: "empty_response",
    });
  }

  async testConnection(signal?: AbortSignal): Promise<void> {
    const response = await requestGet(
      `${this.baseUrl}/models`,
      authHeaders(this.config.apiKey),
      LABEL,
      this.config.apiKey,
      signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);
  }
}
