import { ProviderError, isAbortError } from "./types";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
];

/** Remove anything that looks like an API key before a message is shown or logged. */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      result = result.split(secret).join("[redacted]");
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[redacted]");
  }
  return result;
}

export function parseProviderErrorMessage(bodyText: string): string {
  const text = bodyText.trim();
  if (!text) {
    return "";
  }
  try {
    const parsed = JSON.parse(text) as Record<string, any>;
    const candidate =
      parsed?.error?.message ??
      parsed?.error?.error?.message ??
      (typeof parsed?.error === "string" ? parsed.error : undefined) ??
      parsed?.message ??
      parsed?.detail;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  } catch {
    // Fall through to the raw text.
  }
  return text.replace(/\s+/g, " ").slice(0, 400);
}

export function httpError(
  providerLabel: string,
  response: Response,
  bodyText: string,
  apiKey: string,
): ProviderError {
  const status = response.status;
  const detail = redactSecrets(parseProviderErrorMessage(bodyText), [apiKey]);
  const suffix = detail ? ` Details: ${detail}` : "";
  let message: string;
  let code: string;
  let retryable = false;

  switch (status) {
    case 400:
      message = `${providerLabel} rejected the request (400). Check the model ID and settings.${suffix}`;
      code = "bad_request";
      break;
    case 401:
      message = `${providerLabel} rejected the API key (401). Check the key in Settings.${suffix}`;
      code = "invalid_api_key";
      break;
    case 402:
      message = `${providerLabel} reports insufficient credit or quota (402).${suffix}`;
      code = "quota";
      break;
    case 403:
      message = `${providerLabel} denied access (403). The key may not have permission for this model.${suffix}`;
      code = "forbidden";
      break;
    case 404:
      message = `${providerLabel} could not find the endpoint or model (404). Check the base URL and model ID.${suffix}`;
      code = "not_found";
      break;
    case 408:
      message = `${providerLabel} timed out (408). Try again.${suffix}`;
      code = "timeout";
      retryable = true;
      break;
    case 413:
      message = `${providerLabel} says the request is too large (413). Remove some context or lower the output length.${suffix}`;
      code = "too_large";
      break;
    case 429:
      message = `${providerLabel} rate-limited the request or the quota is exhausted (429). Wait a moment or check your plan.${suffix}`;
      code = "rate_limited";
      retryable = true;
      break;
    default:
      if (status >= 500) {
        message = `${providerLabel} had a server error (${status}). Try again shortly.${suffix}`;
        code = "server_error";
        retryable = true;
      } else {
        message = `${providerLabel} returned HTTP ${status}.${suffix}`;
        code = "http_error";
      }
  }
  return new ProviderError(message, { code, status, retryable });
}

export function networkError(
  providerLabel: string,
  error: unknown,
  apiKey = "",
): ProviderError {
  if (error instanceof ProviderError) {
    return error;
  }
  if (isAbortError(error)) {
    return new ProviderError("Request cancelled.", {
      code: "aborted",
      retryable: false,
    });
  }
  const raw = error instanceof Error ? error.message : String(error);
  return new ProviderError(
    `Could not reach ${providerLabel}. Check your internet connection and the base URL. (${redactSecrets(raw, apiKey ? [apiKey] : [])})`,
    { code: "network_error", retryable: true },
  );
}

export function friendlyError(error: unknown, apiKey = ""): string {
  if (error instanceof ProviderError) {
    return redactSecrets(error.message, [apiKey]);
  }
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw || "Unexpected error.", [apiKey]);
}
