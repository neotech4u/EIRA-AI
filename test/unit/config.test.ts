import test from "node:test";
import assert from "node:assert/strict";
import {
  createProvider,
  friendlyError,
  httpError,
  isProviderId,
  networkError,
  normalizeBaseUrl,
  redactSecrets,
  resolveMaxTokens,
  validateProviderConfig,
  type ProviderConfig,
} from "../../src/ai";

const base: ProviderConfig = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk-test-key-1234567890",
  model: "gpt-test",
  maxOutputTokens: 1024,
};

test("isProviderId only accepts known providers", () => {
  for (const id of ["mock", "openai", "compatible", "gemini", "anthropic"]) {
    assert.equal(isProviderId(id), true);
  }
  assert.equal(isProviderId("openai-assistants"), false);
  assert.equal(isProviderId(""), false);
  assert.equal(isProviderId(undefined), false);
});

test("validateProviderConfig fills defaults for the Mock provider", () => {
  const config = validateProviderConfig({ provider: "mock" });
  assert.equal(config.provider, "mock");
  assert.equal(config.maxOutputTokens, 1024);
  assert.equal(config.apiKey, "");
});

test("validateProviderConfig requires model and API key for real providers", () => {
  assert.throws(
    () => validateProviderConfig({ ...base, model: "  " }),
    /Enter a model ID/,
  );
  assert.throws(
    () => validateProviderConfig({ ...base, apiKey: "" }),
    /Enter an API key/,
  );
  assert.throws(
    () => validateProviderConfig({ ...base, baseUrl: "" }),
    /Enter a base URL/,
  );
  const ok = validateProviderConfig({ ...base });
  assert.equal(ok.model, "gpt-test");
  assert.equal(ok.apiKey, "sk-test-key-1234567890");
});

test("validateProviderConfig allows keyless OpenAI-compatible servers", () => {
  const config = validateProviderConfig({
    provider: "compatible",
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.1",
    apiKey: "",
  });
  assert.equal(config.provider, "compatible");
  assert.equal(config.apiKey, "");
});

test("validateProviderConfig falls back to Mock for unknown provider ids", () => {
  const config = validateProviderConfig({ provider: "bogus" as any });
  assert.equal(config.provider, "mock");
});

test("normalizeBaseUrl trims trailing slashes and requires a scheme", () => {
  assert.equal(
    normalizeBaseUrl("https://api.openai.com/v1///", "openai"),
    "https://api.openai.com/v1",
  );
  assert.equal(normalizeBaseUrl("", "gemini"), "https://generativelanguage.googleapis.com/v1beta");
  assert.throws(() => normalizeBaseUrl("api.openai.com/v1", "openai"), /must start with https/);
});

test("normalizeBaseUrl only allows plain http for local servers", () => {
  assert.equal(
    normalizeBaseUrl("http://localhost:11434/v1", "compatible"),
    "http://localhost:11434/v1",
  );
  assert.equal(
    normalizeBaseUrl("http://127.0.0.1:1234/v1/", "compatible"),
    "http://127.0.0.1:1234/v1",
  );
  assert.equal(
    normalizeBaseUrl("http://[::1]:8080/v1", "compatible"),
    "http://[::1]:8080/v1",
  );
  assert.throws(
    () => normalizeBaseUrl("http://example.com/v1", "compatible"),
    /only allowed for local servers/,
  );
  assert.throws(
    () => normalizeBaseUrl("http://localhost.evil.example/v1", "compatible"),
    /only allowed for local servers/,
  );
});

test("resolveMaxTokens applies overrides and clamps to a sane range", () => {
  assert.equal(resolveMaxTokens(base), 1024);
  assert.equal(resolveMaxTokens(base, 2048), 2048);
  assert.equal(resolveMaxTokens(base, 0), 1024);
  assert.equal(resolveMaxTokens(base, 999999), 32768);
  assert.equal(resolveMaxTokens({ ...base, maxOutputTokens: 640.7 }), 640);
});

test("createProvider returns the adapter matching the provider id", () => {
  assert.equal(createProvider(validateProviderConfig({ provider: "mock" })).id, "mock");
  assert.equal(createProvider(base).id, "openai");
  assert.equal(
    createProvider({
      ...base,
      provider: "compatible",
      baseUrl: "http://localhost:11434/v1",
      apiKey: "",
    }).id,
    "compatible",
  );
  assert.equal(createProvider({ ...base, provider: "gemini" }).id, "gemini");
  assert.equal(createProvider({ ...base, provider: "anthropic" }).id, "anthropic");
});

test("redactSecrets removes known keys and key-shaped strings", () => {
  assert.equal(
    redactSecrets("key=super-secret-value failed", ["super-secret-value"]),
    "key=[redacted] failed",
  );
  assert.equal(
    redactSecrets("Authorization: Bearer abcdefghijklmnop1234"),
    "Authorization: [redacted]",
  );
  assert.equal(
    redactSecrets("used AIzaSyA1234567890abcdefghijklmnop"),
    "used [redacted]",
  );
});

test("httpError maps status codes to friendly retryable errors", () => {
  const key = "sk-test-key-1234567890";
  const make = (status: number, body = "") =>
    new Response(body, { status });

  const unauthorized = httpError("OpenAI", make(401), "", key);
  assert.equal(unauthorized.code, "invalid_api_key");
  assert.equal(unauthorized.retryable, false);
  assert.match(unauthorized.message, /rejected the API key \(401\)/);

  const notFound = httpError(
    "OpenAI",
    make(404, '{"error":{"message":"model not found"}}'),
    '{"error":{"message":"model not found"}}',
    key,
  );
  assert.equal(notFound.code, "not_found");
  assert.match(notFound.message, /model not found/);

  const rateLimited = httpError("OpenAI", make(429), "", key);
  assert.equal(rateLimited.code, "rate_limited");
  assert.equal(rateLimited.retryable, true);

  const server = httpError("OpenAI", make(503), "", key);
  assert.equal(server.code, "server_error");
  assert.equal(server.retryable, true);

  const badRequest = httpError("OpenAI", make(400, "plain text problem"), "plain text problem", key);
  assert.equal(badRequest.code, "bad_request");
  assert.match(badRequest.message, /plain text problem/);
});

test("friendlyError hides an API key echoed in an unexpected error", () => {
  const message = friendlyError(new Error("Failed with key sk-test-key-1234567890"), "sk-test-key-1234567890");
  assert.doesNotMatch(message, /sk-test-key-1234567890/);
  assert.match(message, /\[redacted\]/);
});

test("networkError redacts an explicit non-pattern API key", () => {
  const err = networkError(
    "OpenAI",
    new Error("fetch failed for custom-token-987654"),
    "custom-token-987654",
  );
  assert.doesNotMatch(err.message, /custom-token-987654/);
  assert.match(err.message, /\[redacted\]/);
});

