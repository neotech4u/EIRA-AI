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
import { createAbortController } from "../utils/runtime";
import { cancelTimeout, scheduleTimeout } from "../utils/timers";

const LABEL = "Google Gemini";
const DEFAULT_FIRST_CHUNK_TIMEOUT_MS = 25000;

export interface GeminiProviderOptions {
  /** Time to wait for the first SSE text chunk before falling back to JSON generateContent. */
  firstChunkTimeoutMs?: number;
}

function authHeaders(apiKey: string): Record<string, string> {
  return { "x-goog-api-key": apiKey };
}

function normalizeGeminiModel(model: string): string {
  return model.trim().replace(/^models\//i, "");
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
  blockReason?: string;
} {
  const blockReason = payload.promptFeedback?.blockReason
    ? String(payload.promptFeedback.blockReason)
    : undefined;
  const candidate = payload.candidates?.[0];
  if (!candidate) {
    return { text: "", blockReason };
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
    finishReason: candidate.finishReason
      ? String(candidate.finishReason)
      : undefined,
    blockReason,
  };
}

function modelUrl(baseUrl: string, model: string, method: string): string {
  return `${baseUrl}/models/${encodeURIComponent(normalizeGeminiModel(model))}:${method}`;
}

function emptyOutputError(
  finishReason?: string,
  blockReason?: string,
): ProviderError {
  if (blockReason) {
    return new ProviderError(
      `Gemini blocked the request (${blockReason}). Try rephrasing or narrowing the attached passage.`,
      { code: "blocked" },
    );
  }
  if (finishReason === "MAX_TOKENS") {
    return new ProviderError(
      "Gemini used all output tokens for internal thinking before writing an answer. Raise Maximum output tokens in Settings (for example, 2048–4096) and try again.",
      { code: "max_tokens_empty" },
    );
  }
  return new ProviderError("Gemini returned no text output.", {
    code: "empty_response",
  });
}

function isTimeoutSignal(error: unknown, stallTriggered: boolean): boolean {
  if (!stallTriggered) return false;
  if (error instanceof ProviderError && error.code === "aborted") return true;
  if (error && typeof error === "object" && (error as any).name === "AbortError") {
    return true;
  }
  return error instanceof Error && /abort/i.test(error.message);
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  private readonly config: ProviderConfig;
  private readonly baseUrl: string;
  private readonly firstChunkTimeoutMs: number;

  constructor(
    config: ProviderConfig,
    baseUrl: string,
    options: GeminiProviderOptions = {},
  ) {
    this.config = config;
    this.baseUrl = baseUrl;
    this.firstChunkTimeoutMs =
      options.firstChunkTimeoutMs ?? DEFAULT_FIRST_CHUNK_TIMEOUT_MS;
  }

  private buildChatBody(request: StreamRequest): Record<string, unknown> {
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
    return body;
  }

  private async generateContentOnce(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; finishReason?: string }> {
    const response = await postJson(
      modelUrl(this.baseUrl, this.config.model, "generateContent"),
      authHeaders(this.config.apiKey),
      body,
      LABEL,
      this.config.apiKey,
      signal,
    );
    await ensureOk(response, LABEL, this.config.apiKey);
    const payload = await readJsonBody(response, LABEL, this.config.apiKey);
    const { text, finishReason, blockReason } = extractCandidateText(payload);
    if (!text) {
      throw emptyOutputError(finishReason, blockReason);
    }
    return { text, finishReason };
  }

  async *streamChat(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const body = this.buildChatBody(request);
    const streamController = createAbortController();
    let stallTimedOut = false;
    let receivedText = false;
    let finished = false;
    let finishReason: string | undefined;
    let blockReason: string | undefined;

    const onCallerAbort = () => streamController.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        streamController.abort();
      } else {
        request.signal.addEventListener("abort", onCallerAbort);
      }
    }

    const firstChunkTimer = scheduleTimeout(() => {
      if (!receivedText && !request.signal?.aborted) {
        stallTimedOut = true;
        streamController.abort();
      }
    }, this.firstChunkTimeoutMs);

    try {
      const response = await postJson(
        `${modelUrl(this.baseUrl, this.config.model, "streamGenerateContent")}?alt=sse`,
        authHeaders(this.config.apiKey),
        body,
        LABEL,
        this.config.apiKey,
        streamController.signal,
      );
      await ensureOk(response, LABEL, this.config.apiKey);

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
        const extracted = extractCandidateText(payload);
        if (extracted.blockReason) {
          blockReason = extracted.blockReason;
        }
        if (extracted.text) {
          if (!receivedText) {
            receivedText = true;
            cancelTimeout(firstChunkTimer);
          }
          yield { type: "text", delta: extracted.text };
        }
        if (extracted.finishReason) {
          finishReason = extracted.finishReason;
          finished = true;
          break;
        }
      }
    } catch (error) {
      // If the SSE stream stalled before producing any text (common with proxies,
      // VPNs, or Windows HTTP/2 buffering), fall back to plain JSON generateContent.
      if (isTimeoutSignal(error, stallTimedOut) && !request.signal?.aborted) {
        cancelTimeout(firstChunkTimer);
        if (request.signal) {
          request.signal.removeEventListener("abort", onCallerAbort);
        }
        const fallback = await this.generateContentOnce(body, request.signal);
        yield { type: "text", delta: fallback.text };
        yield { type: "done", finishReason: fallback.finishReason };
        return;
      }
      throw networkError(LABEL, error, this.config.apiKey);
    } finally {
      cancelTimeout(firstChunkTimer);
      if (request.signal) {
        request.signal.removeEventListener("abort", onCallerAbort);
      }
    }

    if (!receivedText && (blockReason || finishReason === "MAX_TOKENS")) {
      throw emptyOutputError(finishReason, blockReason);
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
    const { text, finishReason, blockReason } = extractCandidateText(payload);
    if (!text) {
      throw emptyOutputError(finishReason, blockReason);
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
