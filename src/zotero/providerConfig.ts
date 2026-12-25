import {
  DEFAULT_BASE_URLS,
  isProviderId,
  validateProviderConfig,
  type ProviderConfig,
  type ProviderId,
} from "../ai";
import { getPref, setPref } from "../utils/prefs";
import { getApiKey } from "./secrets";

export interface StoredProviderPrefs {
  provider: ProviderId;
  baseUrl: string;
  model: string;
  maxOutputTokens: number;
}

export function getSelectedProvider(): ProviderId {
  const value = getPref("provider");
  return isProviderId(value) ? value : "mock";
}

export function getDefaultBaseUrl(provider: ProviderId): string {
  return DEFAULT_BASE_URLS[provider] ?? "";
}

/**
 * Read the persisted provider settings and resolve the API key from the login
 * manager. Throws a ProviderError with a user-readable message when required
 * settings are missing.
 */
export async function loadProviderConfig(): Promise<ProviderConfig> {
  const provider = getSelectedProvider();
  const storedBaseUrl = String(getPref("baseUrl") || "").trim();
  const apiKey = await getApiKey(provider);
  const rawMax = Number(getPref("maxOutputTokens"));
  return validateProviderConfig({
    provider,
    baseUrl: storedBaseUrl || getDefaultBaseUrl(provider),
    model: String(getPref("model") || ""),
    apiKey,
    maxOutputTokens: Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 1024,
  });
}

/** Save non-secret provider settings. API keys are saved separately. */
export function saveProviderPrefs(prefs: StoredProviderPrefs): void {
  const provider: ProviderId = isProviderId(prefs.provider)
    ? prefs.provider
    : "mock";
  setPref("provider", provider);
  setPref("baseUrl", prefs.baseUrl.trim());
  setPref("model", prefs.model.trim());
  const max = Number.isFinite(prefs.maxOutputTokens)
    ? Math.max(128, Math.min(16384, Math.round(prefs.maxOutputTokens)))
    : 1024;
  setPref("maxOutputTokens", max);
}
