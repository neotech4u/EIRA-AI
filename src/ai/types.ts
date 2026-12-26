import type { JsonSchema } from "./json";

export type ProviderId =
  | "mock"
  | "openai"
  | "compatible"
  | "gemini"
  | "anthropic";

export const PROVIDER_IDS: ProviderId[] = [
  "mock",
  "openai",
  "compatible",
  "gemini",
  "anthropic",
];

export const DEFAULT_BASE_URLS: Record<ProviderId, string> = {
  mock: "",
  openai: "https://api.openai.com/v1",
  compatible: "https://openrouter.ai/api/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  anthropic: "https://api.anthropic.com/v1",
};

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  mock: "Mock / demo (no network, no key)",
  openai: "OpenAI (Responses API)",
  compatible: "OpenAI-compatible (Chat Completions)",
  gemini: "Google Gemini",
  anthropic: "Anthropic Claude",
};

export const PROVIDER_PLACEHOLDERS: Record<ProviderId, string> = {
  mock: "mock-model",
  openai: "e.g. gpt-4.1-mini (enter your model)",
  compatible: "e.g. openrouter model id, llama3.1, mistral",
  gemini: "e.g. gemini-2.5-flash",
  anthropic: "e.g. claude-sonnet-4-5",
};

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ProviderConfig {
  provider: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxOutputTokens: number;
  temperature?: number;
}

export interface StreamRequest {
  messages: ChatMessage[];
  signal?: AbortSignal;
  maxOutputTokens?: number;
  temperature?: number;
}

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "done"; finishReason?: string }
  | { type: "error"; message: string; retryable: boolean };

export interface StructuredRequest {
  system: string;
  user: string;
  schema: JsonSchema;
  schemaName: string;
  schemaDescription?: string;
  signal?: AbortSignal;
  maxOutputTokens?: number;
}

export interface AIProvider {
  readonly id: ProviderId;
  streamChat(request: StreamRequest): AsyncGenerator<StreamEvent>;
  generateStructured(request: StructuredRequest): Promise<unknown>;
  testConnection(signal?: AbortSignal): Promise<void>;
}

export class ProviderError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { code?: string; status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.code = options.code ?? "provider_error";
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export function normalizeBaseUrl(baseUrl: string, provider: ProviderId): string {
  const fallback = DEFAULT_BASE_URLS[provider];
  const value = (baseUrl || fallback).trim().replace(/\/+$/, "");
  if (!value) {
    return "";
  }
  if (!/^https?:\/\//i.test(value)) {
    throw new ProviderError(
      "Base URL must start with https:// (or http:// for a local server).",
      { code: "invalid_base_url" },
    );
  }
  // Plain http would send the API key in clear text, so it is only accepted
  // for servers running on this computer (Ollama, LM Studio, vLLM, ...).
  if (/^http:\/\//i.test(value)) {
    let hostname: string;
    try {
      hostname = new URL(value).hostname.toLowerCase();
    } catch {
      hostname = "";
    }
    const local =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1";
    if (!local) {
      throw new ProviderError(
        "Base URL must use https://. Plain http:// is only allowed for local servers (localhost or 127.0.0.1).",
        { code: "invalid_base_url" },
      );
    }
  }
  return value;
}

export function resolveMaxTokens(
  config: ProviderConfig,
  override?: number,
): number {
  const value = override ?? config.maxOutputTokens;
  if (!Number.isFinite(value) || value < 1) {
    return 1024;
  }
  return Math.min(Math.floor(value), 32768);
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = (error as { name?: unknown }).name;
  if (name === "AbortError") {
    return true;
  }
  return (
    error instanceof Error && /aborted|abort/i.test(error.message)
  );
}
