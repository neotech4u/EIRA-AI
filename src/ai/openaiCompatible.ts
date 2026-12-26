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
  collectTextParts,
  ensureOk,
  parseSseJson,
  postJson,
  readJsonBody,
  requestGet,
} from "./http";
import { iterateSSE } from "./sse";
import { extractJson } from "./json";
import { networkError } from "./errors";

const LABEL = "OpenAI-compatible provider";

function authHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Title": "EIRA AI",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function schemaInstructions(request: StructuredRequest): string {
  return [
    request.system,
    "",
    "Respond with a single JSON value and nothing else. It must conform to this JSON Schema:",
    JSON.stringify(request.schema),
  ].join("\n");
}

export class OpenAICompatibleProvider implements AIProvider {
  readonly id = "compatible" as const;
  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig, baseUrl: string) {
    this.config = config;
    this.baseUrl = baseUrl;
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages,
      stream: true,
      max_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
    };
    const temperature = request.temperature ?? this.config.temperature;
    if (temperature !== undefined) {
      body.temperature = temperature;
    }
    const response = await postJson(
      `${this.baseUrl}/chat/completions`,
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);

    let finished = false;
    let finishReason: string | undefined;

    try {
      for await (const message of iterateSSE(response)) {
        if (finished) break;
        if (message.data.trim() === "[DONE]") {
          finished = true;
          break;
        }
        let payload: Record<string, any>;
        try {
          payload = parseSseJson(message.data, LABEL);
        } catch {
          // Skip non-JSON keep-alive/comment payloads from compatible gateways.
          continue;
        }
        if (payload.error) {
          const message =
            typeof payload.error === "string"
              ? payload.error
              : (payload.error.message ?? "The provider reported a stream error.");
          throw new ProviderError(message, {
            code: "stream_error",
            retryable: payload.error.code === 429 || payload.error.code >= 500,
          });
        }
        const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
        if (!choice) continue;
        const delta = collectTextParts(choice.delta?.content);
        if (delta) {
          yield { type: "text", delta };
        }
        if (choice.finish_reason) {
          finishReason = String(choice.finish_reason);
          finished = true;
          break;
        }
      }
    } catch (error) {
      throw networkError(LABEL, error, this.config.apiKey);
    }

    yield { type: "done", finishReason };
  }

  async generateStructured(request: StructuredRequest): Promise<unknown> {
    const messages = [
      { role: "system", content: schemaInstructions(request) },
      { role: "user", content: request.user },
    ];
    const baseBody: Record<string, unknown> = {
      model: this.config.model,
      messages,
      stream: false,
      max_tokens: resolveMaxTokens(this.config, request.maxOutputTokens),
    };

    const send = (jsonMode: boolean) =>
      postJson(
        `${this.baseUrl}/chat/completions`,
        authHeaders(this.config.apiKey),
        jsonMode
          ? { ...baseBody, response_format: { type: "json_object" } }
          : baseBody,
        LABEL,
        this.config.apiKey,
        request.signal,
      );

    let response = await send(true);
    if (!response.ok && (response.status === 400 || response.status === 422)) {
      // Plenty of compatible servers don't implement response_format. Retry
      // without it; the schema is already in the system message.
      response = await send(false);
    }
    await ensureOk(response, LABEL, this.config.apiKey);
    const payload = await readJsonBody(response, LABEL, this.config.apiKey);
    const choice = payload.choices?.[0];
    const text = collectTextParts(choice?.message?.content);
    if (!text) {
      throw new ProviderError("The provider returned no structured output.", {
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
