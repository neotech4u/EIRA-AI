import { httpError, networkError, redactSecrets } from "./errors";
import { ProviderError } from "./types";

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  providerLabel: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw networkError(providerLabel, error, apiKey);
  }
}

export async function requestGet(
  url: string,
  headers: Record<string, string>,
  providerLabel: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, { method: "GET", headers, signal });
  } catch (error) {
    throw networkError(providerLabel, error, apiKey);
  }
}

export async function ensureOk(
  response: Response,
  providerLabel: string,
  apiKey: string,
): Promise<Response> {
  if (response.ok) {
    return response;
  }
  let text = "";
  try {
    text = await response.text();
  } catch {
    // Ignore body-read failures; the status code is still useful.
  }
  throw httpError(providerLabel, response, text, apiKey);
}

export async function readJsonBody(
  response: Response,
  providerLabel: string,
  apiKey: string,
): Promise<Record<string, any>> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw networkError(providerLabel, error, apiKey);
  }
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    throw new ProviderError(
      `${providerLabel} returned a non-JSON response: ${redactSecrets(text.slice(0, 200), [apiKey])}`,
      { code: "invalid_response" },
    );
  }
}

export function parseSseJson(data: string, providerLabel: string): Record<string, any> {
  try {
    return JSON.parse(data) as Record<string, any>;
  } catch {
    throw new ProviderError(
      `${providerLabel} sent an unreadable stream chunk.`,
      { code: "invalid_stream_chunk", retryable: true },
    );
  }
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function collectTextParts(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const record = part as Record<string, unknown>;
          if (typeof record.text === "string") return record.text;
          if (typeof record.content === "string") return record.content;
        }
        return "";
      })
      .join("");
  }
  return "";
}
