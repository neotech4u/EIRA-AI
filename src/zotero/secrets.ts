import type { ProviderId } from "../ai/types";
import { withTimeout } from "../utils/timers";

/**
 * API keys live in Zotero's login manager, not in prefs or conversation files.
 * Zotero 11 requires the async login-manager methods.
 */
const LOGIN_ORIGIN = "https://eira-ai.invalid";
const LOGIN_REALM = "EIRA AI API key";
const LOGIN_TIMEOUT_MS = 10000;

function log(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `: ${error.message}` : "";
  Zotero.debug(`[ZRCopilot] ${message}${detail}`);
}

function createLoginInfo(provider: ProviderId, apiKey: string): nsILoginInfo {
  const info = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(
    Ci.nsILoginInfo,
  ) as nsILoginInfo;
  // For an HTTP-realm login, formSubmitURL must be null. Passing an empty
  // string makes Gecko treat it as a form-action origin and reject the login
  // because both fields are set.
  info.init(LOGIN_ORIGIN, null as any, LOGIN_REALM, provider, apiKey, "", "");
  return info;
}

async function findLogins(provider: ProviderId): Promise<nsILoginInfo[]> {
  await Services.logins.initializationPromise;
  const logins = (await Services.logins.searchLoginsAsync({
    origin: LOGIN_ORIGIN,
    httpRealm: LOGIN_REALM,
  })) as nsILoginInfo[];
  return (logins ?? []).filter(
    (login) =>
      login.origin === LOGIN_ORIGIN &&
      login.httpRealm === LOGIN_REALM &&
      login.username === provider,
  );
}

export async function getApiKey(provider: ProviderId): Promise<string> {
  if (provider === "mock") {
    return "";
  }
  try {
    const logins = await withTimeout(
      findLogins(provider),
      LOGIN_TIMEOUT_MS,
      `Timed out reading saved ${provider} key from Zotero login manager.`,
    );
    return logins[0]?.password ?? "";
  } catch (error) {
    log(`Could not read API key from login manager`, error);
    return "";
  }
}

export async function setApiKey(provider: ProviderId, apiKey: string): Promise<void> {
  if (provider === "mock") {
    return;
  }
  await Services.logins.initializationPromise;
  const existing = await findLogins(provider);
  for (const login of existing) {
    const loginManager = Services.logins as any;
    if (typeof loginManager.removeLoginAsync === "function") {
      await loginManager.removeLoginAsync(login);
    } else if (typeof loginManager.removeLogin === "function") {
      loginManager.removeLogin(login);
    }
  }
  const trimmed = apiKey.trim();
  if (trimmed) {
    await Services.logins.addLoginAsync(createLoginInfo(provider, trimmed));
  }
}

export async function hasApiKey(provider: ProviderId): Promise<boolean> {
  return (await getApiKey(provider)).length > 0;
}

export async function clearAllApiKeys(): Promise<void> {
  for (const provider of ["openai", "compatible", "gemini", "anthropic"] as ProviderId[]) {
    try {
      await setApiKey(provider, "");
    } catch (error) {
      log(`Could not clear API key for ${provider}`, error);
    }
  }
}
