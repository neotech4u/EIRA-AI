import { AnthropicProvider } from "./anthropic";
import { GeminiProvider } from "./gemini";
import { MockProvider } from "./mock";
import { OpenAICompatibleProvider } from "./openaiCompatible";
import { OpenAIResponsesProvider } from "./openaiResponses";
import {
  DEFAULT_BASE_URLS,
  PROVIDER_IDS,
  ProviderError,
  normalizeBaseUrl,
  type AIProvider,
  type ProviderConfig,
  type ProviderId,
} from "./types";

export * from "./types";
export * from "./errors";
export * from "./json";
export * from "./sse";

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && PROVIDER_IDS.includes(value as ProviderId);
}

export function validateProviderConfig(
  config: Partial<ProviderConfig>,
): ProviderConfig {
  const provider: ProviderId = isProviderId(config.provider)
    ? config.provider
    : "mock";
  const normalized: ProviderConfig = {
    provider,
    baseUrl: (config.baseUrl ?? DEFAULT_BASE_URLS[provider] ?? "").trim(),
    apiKey: config.apiKey ?? "",
    model: (config.model ?? "").trim(),
    maxOutputTokens:
      typeof config.maxOutputTokens === "number" && config.maxOutputTokens > 0
        ? config.maxOutputTokens
        : 1024,
    temperature: config.temperature,
  };
  if (provider !== "mock") {
    if (!normalized.model) {
      throw new ProviderError("Enter a model ID in Settings first.", {
        code: "missing_model",
      });
    }
    if (!normalized.baseUrl) {
      throw new ProviderError("Enter a base URL in Settings first.", {
        code: "missing_base_url",
      });
    }
    normalizeBaseUrl(normalized.baseUrl, provider);
    if (provider !== "compatible" && !normalized.apiKey) {
      throw new ProviderError("Enter an API key in Settings first.", {
        code: "missing_api_key",
      });
    }
  }
  return normalized;
}

export function createProvider(config: ProviderConfig): AIProvider {
  const validated = validateProviderConfig(config);
  const baseUrl = normalizeBaseUrl(validated.baseUrl, validated.provider);
  switch (validated.provider) {
    case "mock":
      return new MockProvider(validated);
    case "openai":
      return new OpenAIResponsesProvider(validated, baseUrl);
    case "compatible":
      return new OpenAICompatibleProvider(validated, baseUrl);
    case "gemini":
      return new GeminiProvider(validated, baseUrl);
    case "anthropic":
      return new AnthropicProvider(validated, baseUrl);
    default:
      throw new ProviderError("Unsupported provider.");
  }
}
