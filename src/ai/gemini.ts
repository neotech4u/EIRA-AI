import {
  ProviderError,
  resolveMaxTokens,
  type AIProvider,
  type ChatMessage,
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
import { extractJson, stripSchemaForGemini, type JsonSchema } from "./json";
import { networkError } from "./errors";

const LABEL = "Google Gemini";

function authHeaders(apiKey: string): Record<string, string> {
  return { "x-goog-api-key": apiKey };
}

function toGeminiContents(messages: ChatMessage[]) {
  return messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    }));
}

function systemInstruction(messages: ChatMessage[]) {
  const system = messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
  return system ? { parts: [{ text: system }] } : undefined;
}

function extractCandidateText(payload: Record<string, any>): {
  text: string;
  finishReason?: string;
} {
  const candidate = payload.candidates?.[0];
  if (!candidate) {
    return { text: "" };
  }
  let text = "";
  const parts = candidate.content?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (part && part.thought !== true && typeof part.text === "string") {
        text += part.text;
      }
    }
  }
  return {
    text,
    finishReason: candidate.finishReason ? String(candidate.finishReason) : undefined,
  };
}

function modelUrl(baseUrl: string, model: string, method: string): string {
  return `${baseUrl}/models/${encodeURIComponent(model)}:${method}`;
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig, baseUrl: string) {
    this.config = config;
    this.baseUrl = baseUrl;
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: resolveMaxTokens(this.config, request.maxOutputTokens),
    };
    const temperature = request.temperature ?? this.config.temperature;
    if (temperature !== undefined) {
      generationConfig.temperature = temperature;
    }
    const body: Record<string, unknown> = {
      contents: toGeminiContents(request.messages),
      generationConfig,
    };
    const system = systemInstruction(request.messages);
    if (system) {
      body.systemInstruction = system;
    }

    const response = await postJson(
      `${modelUrl(this.baseUrl, this.config.model, "streamGenerateContent")}?alt=sse`,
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
        if (finished || message.data.trim() === "[DONE]") break;
        let payload: Record<string, any>;
        try {
          payload = parseSseJson(message.data, LABEL);
        } catch {
          // Skip non-JSON keep-alive/comment payloads from gateways.
          continue;
        }
        if (payload.error) {
          throw new ProviderError(
            payload.error.message ?? "Gemini reported a stream error.",
            {
              code: "stream_error",
              retryable:
                payload.error.status === "RESOURCE_EXHAUSTED" ||
                payload.error.code === 429 ||
                payload.error.code >= 500,
            },
          );
        }
        const { text, finishReason: reason } = extractCandidateText(payload);
        if (text) {
          yield { type: "text", delta: text };
        }
        if (reason) {
          finishReason = reason;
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
    const body = {
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts: [{ text: request.user }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: stripSchemaForGemini(request.schema as JsonSchema),
        maxOutputTokens: resolveMaxTokens(this.config, request.maxOutputTokens),
      },
    };
    const response = await postJson(
      modelUrl(this.baseUrl, this.config.model, "generateContent"),
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      request.signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);
    const payload = await readJsonBody(response, LABEL, this.config.apiKey);
    const { text } = extractCandidateText(payload);
    if (!text) {
      throw new ProviderError("Gemini returned no structured output.", {
        code: "empty_response",
      });
    }
    return extractJson(collectTextParts(text));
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
