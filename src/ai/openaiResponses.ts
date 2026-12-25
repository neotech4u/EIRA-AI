import { ProviderError, type AIProvider, type ProviderConfig } from "./types";
import { resolveMaxTokens } from "./types";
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
import type {
  StreamEvent,
  StreamRequest,
  StructuredRequest,
} from "./types";

const LABEL = "OpenAI";

function authHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}` };
}

function extractResponseText(payload: Record<string, any>): string {
  if (typeof payload.output_text === "string" && payload.output_text) {
    return payload.output_text;
  }
  const output = Array.isArray(payload.output) ? payload.output : [];
  let text = "";
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        (part.type === "output_text" || part.type === "text") &&
        typeof part.text === "string"
      ) {
        text += part.text;
      }
    }
  }
  return text;
}

function streamErrorFromEvent(
  payload: Record<string, any>,
): { message: string; retryable: boolean } | null {
  if (payload.type === "error") {
    return {
      message:
        payload.message ??
        payload.error?.message ??
        "OpenAI reported a stream error.",
      retryable: payload.code === "rate_limit_exceeded" || payload.code === "server_error",
    };
  }
  if (payload.type === "response.failed") {
    const error = payload.response?.error;
    return {
      message: error?.message ?? "OpenAI could not complete the response.",
      retryable: error?.code === "rate_limit_exceeded" || error?.code === "server_error",
    };
  }
  return null;
}

export class OpenAIResponsesProvider implements AIProvider {
  readonly id = "openai" as const;
  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig, baseUrl: string) {
    this.config = config;
    this.baseUrl = baseUrl;
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const body = {
      model: this.config.model,
      input: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      stream: true,
      max_output_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
    };
    const response = await postJson(
      `${this.baseUrl}/responses`,
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);

    let emittedText = false;
    let finished = false;
    let finishReason: string | undefined;
    const events: StreamEvent[] = [];

    try {
      await readSSE(response, (message) => {
        if (finished) return;
        if (message.data.trim() === "[DONE]") {
          finished = true;
          return;
        }
        let payload: Record<string, any>;
        try {
          payload = parseSseJson(message.data, LABEL);
        } catch {
          return;
        }
        const streamError = streamErrorFromEvent(payload);
        if (streamError) {
          throw new ProviderError(streamError.message, {
            code: "stream_error",
            retryable: streamError.retryable,
          });
        }
        switch (payload.type) {
          case "response.output_text.delta": {
            const delta = typeof payload.delta === "string" ? payload.delta : "";
            if (delta) {
              emittedText = true;
              events.push({ type: "text", delta });
            }
            break;
          }
          case "response.completed":
          case "response.incomplete": {
            const fallback = extractResponseText(payload.response ?? {});
            if (!emittedText && fallback) {
              emittedText = true;
              events.push({ type: "text", delta: fallback });
            }
            finishReason =
              payload.response?.incomplete_details?.reason ??
              payload.response?.status ??
              undefined;
            finished = true;
            break;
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
      input: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      max_output_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
      text: {
        format: {
          type: "json_schema",
          name: request.schemaName,
          description: request.schemaDescription,
          schema: request.schema,
          strict: false,
        },
      },
    };
    const response = await postJson(
      `${this.baseUrl}/responses`,
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);
    const payload = await readJsonBody(response, LABEL, this.config.apiKey);
    const text = extractResponseText(payload);
    if (!text) {
      throw new ProviderError("OpenAI returned no structured output.", {
        code: "empty_response",
      });
    }
    return extractJson(text);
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
