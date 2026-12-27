import { config, version } from "../package.json";
import {
  createProvider,
  friendlyError,
  isProviderId,
  PROVIDER_IDS,
  PROVIDER_LABELS,
  PROVIDER_PLACEHOLDERS,
  validateProviderConfig,
  type ProviderConfig,
  type ProviderId,
} from "./ai";
import { PREF_UI_IDS } from "./constants";
import {
  getDefaultBaseUrl,
  getSelectedProvider,
  saveProviderPrefs,
} from "./zotero/providerConfig";
import { getApiKey, hasApiKey, setApiKey } from "./zotero/secrets";
import { getPref, setPref } from "./utils/prefs";

const TEST_TIMEOUT_MS = 20000;

const PROVIDER_HELP: Record<ProviderId, string> = {
  mock: "No network requests are made and no key is needed. Use this to explore the panel's interface.",
  openai: "OpenAI Responses API (/responses), not the older Assistants API. Example model: gpt-4.1-mini.",
  compatible:
    "Any server that implements /chat/completions, such as OpenRouter, Groq, Together, DeepSeek, LM Studio, or Ollama. Local servers usually need no API key.",
  gemini: "Google Gemini generateContent API. Example model: gemini-2.5-flash.",
  anthropic: "Anthropic Messages API. Example model: claude-sonnet-4-5.",
};

type StatusKind = "ok" | "error" | "busy" | "";

/**
 * Initialise the preference pane once its markup has been inserted. Zotero
 * loads pane scripts before appending the fragment, so we poll for the root
 * element instead of assuming it exists.
 */
function start(win: Window): void {
  const doc = win.document;
  let started = false;
  let attempts = 0;

  const tryInit = () => {
    if (started) return;
    const root = doc.getElementById(PREF_UI_IDS.root);
    if (!root) {
      attempts++;
      if (attempts < 200) {
        win.setTimeout(tryInit, 25);
      }
      return;
    }
    started = true;
    try {
      initPane(win, doc);
    } catch (error) {
      Zotero.debug(`[ZRCopilot] Preferences pane failed to initialise: ${String(error)}`);
    }
  };
  tryInit();
}

function initPane(win: Window, doc: Document): void {
  const providerSelect = doc.getElementById(
    PREF_UI_IDS.provider,
  ) as HTMLSelectElement | null;
  const providerHelp = doc.getElementById(PREF_UI_IDS.providerHelp);
  const baseUrlInput = doc.getElementById(
    PREF_UI_IDS.baseUrl,
  ) as HTMLInputElement | null;
  const modelInput = doc.getElementById(
    PREF_UI_IDS.model,
  ) as HTMLInputElement | null;
  const modelHelp = doc.getElementById(PREF_UI_IDS.modelHelp);
  const keyInput = doc.getElementById(
    PREF_UI_IDS.apiKey,
  ) as HTMLInputElement | null;
  const keyHelp = doc.getElementById(PREF_UI_IDS.keyHelp);
  const clearKeyButton = doc.getElementById(
    PREF_UI_IDS.clearKey,
  ) as HTMLButtonElement | null;
  const maxTokensInput = doc.getElementById(
    PREF_UI_IDS.maxTokens,
  ) as HTMLInputElement | null;
  const saveButton = doc.getElementById(
    PREF_UI_IDS.save,
  ) as HTMLButtonElement | null;
  const testButton = doc.getElementById(
    PREF_UI_IDS.test,
  ) as HTMLButtonElement | null;
  const statusEl = doc.getElementById(PREF_UI_IDS.status);
  const organizeModeSelect = doc.getElementById(
    PREF_UI_IDS.organizeMode,
  ) as HTMLSelectElement | null;
  const organizeThresholdInput = doc.getElementById(
    PREF_UI_IDS.organizeThreshold,
  ) as HTMLInputElement | null;
  const organizeMaxTagsInput = doc.getElementById(
    PREF_UI_IDS.organizeMaxTags,
  ) as HTMLInputElement | null;
  const discoverEmailInput = doc.getElementById(
    PREF_UI_IDS.discoverEmail,
  ) as HTMLInputElement | null;
  const discoverOpenAlexInput = doc.getElementById(
    PREF_UI_IDS.discoverOpenAlex,
  ) as HTMLInputElement | null;
  const discoverCrossrefInput = doc.getElementById(
    PREF_UI_IDS.discoverCrossref,
  ) as HTMLInputElement | null;
  const discoverArxivInput = doc.getElementById(
    PREF_UI_IDS.discoverArxiv,
  ) as HTMLInputElement | null;
  const quietModeInput = doc.getElementById(
    PREF_UI_IDS.quietMode,
  ) as HTMLInputElement | null;

  if (
    !providerSelect ||
    !baseUrlInput ||
    !modelInput ||
    !keyInput ||
    !maxTokensInput ||
    !saveButton ||
    !testButton ||
    !statusEl
  ) {
    Zotero.debug("[ZRCopilot] Preferences pane markup is incomplete");
    return;
  }

  let lastProvider: ProviderId = getSelectedProvider();
  let busy = false;

  const setStatus = (text: string, kind: StatusKind = ""): void => {
    statusEl.textContent = text;
    if (kind) {
      statusEl.setAttribute("data-kind", kind);
    } else {
      statusEl.removeAttribute("data-kind");
    }
  };

  const currentProvider = (): ProviderId => {
    const value = providerSelect.value;
    return isProviderId(value) ? value : "mock";
  };

  const refreshKeyHelp = async (): Promise<void> => {
    const provider = currentProvider();
    const mock = provider === "mock";
    keyInput.disabled = mock;
    if (clearKeyButton) clearKeyButton.disabled = mock || busy;
    if (mock) {
      if (keyHelp) {
        keyHelp.textContent = "Not used by the Mock provider. No key is stored or sent.";
      }
      return;
    }
    const saved = await hasApiKey(provider);
    if (keyHelp) {
      keyHelp.textContent = saved
        ? `A key is saved for ${PROVIDER_LABELS[provider]}. Leave this field blank to keep it, or enter a new key to replace it.`
        : `No key is saved for ${PROVIDER_LABELS[provider]} yet.`;
    }
  };

  const applyProviderHints = (): void => {
    const provider = currentProvider();
    if (providerHelp) providerHelp.textContent = PROVIDER_HELP[provider];
    if (modelHelp) {
      modelHelp.textContent =
        provider === "mock"
          ? "Any placeholder value works for the Mock provider."
          : "Enter the exact model ID from your provider. Model names change often, so the add-on does not hard-code a list.";
    }
    const defaultUrl = getDefaultBaseUrl(provider);
    baseUrlInput.placeholder = defaultUrl || "Not used by the Mock provider";
    baseUrlInput.disabled = provider === "mock";
    modelInput.placeholder = PROVIDER_PLACEHOLDERS[provider] || "";
    keyInput.placeholder =
      provider === "mock"
        ? "Not used by the Mock provider"
        : "Paste a key to save or replace it";
  };

  const loadIntoForm = (): void => {
    const provider = getSelectedProvider();
    lastProvider = provider;
    providerSelect.replaceChildren();
    for (const id of PROVIDER_IDS) {
      const option = doc.createElementNS("http://www.w3.org/1999/xhtml", "option");
      option.setAttribute("value", id);
      option.textContent = PROVIDER_LABELS[id];
      providerSelect.appendChild(option);
    }
    providerSelect.value = provider;

    const storedBaseUrl = String(getPref("baseUrl") || "").trim();
    // Show a real endpoint in the field only when it differs from the default.
    baseUrlInput.value =
      storedBaseUrl && storedBaseUrl !== getDefaultBaseUrl(provider)
        ? storedBaseUrl
        : "";
    modelInput.value = String(getPref("model") || "");
    const maxTokens = Number(getPref("maxOutputTokens") || 1024);
    maxTokensInput.value = String(Number.isFinite(maxTokens) ? maxTokens : 1024);
    keyInput.value = "";
    if (organizeModeSelect) {
      organizeModeSelect.value =
        String(getPref("organizeMode") || "suggest") === "auto"
          ? "auto"
          : "suggest";
    }
    if (organizeThresholdInput) {
      const threshold = Number(getPref("organizeThreshold") || 80);
      organizeThresholdInput.value = String(
        Number.isFinite(threshold) ? threshold : 80,
      );
    }
    if (organizeMaxTagsInput) {
      const maxTags = Number(getPref("organizeMaxTags") || 3);
      organizeMaxTagsInput.value = String(
        Number.isFinite(maxTags) ? maxTags : 3,
      );
    }
    if (discoverEmailInput) {
      discoverEmailInput.value = String(getPref("discoverEmail") || "");
    }
    if (discoverOpenAlexInput) {
      discoverOpenAlexInput.checked = getPref("discoverUseOpenAlex") !== false;
    }
    if (discoverCrossrefInput) {
      discoverCrossrefInput.checked = getPref("discoverUseCrossref") !== false;
    }
    if (discoverArxivInput) {
      discoverArxivInput.checked = getPref("discoverUseArxiv") !== false;
    }
    if (quietModeInput) {
      quietModeInput.checked = getPref("quietMode") === true;
    }
    applyProviderHints();
    void refreshKeyHelp();
  };

  const readForm = () => ({
    provider: currentProvider(),
    baseUrl: baseUrlInput.value.trim(),
    model: modelInput.value.trim(),
    maxOutputTokens: Number(maxTokensInput.value || 1024),
  });

  /** Persist the form. Returns true when the values were saved. */
  const persistForm = async (): Promise<boolean> => {
    const form = readForm();
    const model = form.provider === "mock" ? form.model || "mock-model" : form.model;
    saveProviderPrefs({ ...form, model });
    if (organizeModeSelect) {
      setPref(
        "organizeMode",
        organizeModeSelect.value === "auto" ? "auto" : "suggest",
      );
    }
    if (organizeThresholdInput) {
      const raw = Number(organizeThresholdInput.value || 80);
      setPref(
        "organizeThreshold",
        Math.max(50, Math.min(99, Math.round(Number.isFinite(raw) ? raw : 80))),
      );
    }
    if (organizeMaxTagsInput) {
      const raw = Number(organizeMaxTagsInput.value || 3);
      setPref(
        "organizeMaxTags",
        Math.max(1, Math.min(6, Math.round(Number.isFinite(raw) ? raw : 3))),
      );
    }
    if (discoverEmailInput) {
      setPref("discoverEmail", discoverEmailInput.value.trim());
    }
    if (discoverOpenAlexInput) {
      setPref("discoverUseOpenAlex", Boolean(discoverOpenAlexInput.checked));
    }
    if (discoverCrossrefInput) {
      setPref("discoverUseCrossref", Boolean(discoverCrossrefInput.checked));
    }
    if (discoverArxivInput) {
      setPref("discoverUseArxiv", Boolean(discoverArxivInput.checked));
    }
    if (quietModeInput) {
      setPref("quietMode", Boolean(quietModeInput.checked));
    }
    const apiKey = keyInput.value.trim();
    if (form.provider !== "mock" && apiKey) {
      await setApiKey(form.provider, apiKey);
      keyInput.value = "";
    }
    await refreshKeyHelp();
    try {
      (Zotero as any)[config.addonInstance]?.hooks?.onPrefsChanged?.();
    } catch {
      // Main plugin instance may not be active if settings were opened standalone.
    }
    return true;
  };

  /** Build a provider from the current form values, including key handling. */
  const providerFromForm = async (): Promise<ProviderConfig> => {
    const form = readForm();
    const typedKey = keyInput.value.trim();
    const apiKey =
      form.provider === "mock"
        ? ""
        : typedKey || (await getApiKey(form.provider));
    return validateProviderConfig({
      provider: form.provider,
      baseUrl: form.baseUrl || getDefaultBaseUrl(form.provider),
      model: form.model || (form.provider === "mock" ? "mock-model" : ""),
      apiKey,
      maxOutputTokens: Number.isFinite(form.maxOutputTokens)
        ? form.maxOutputTokens
        : 1024,
    });
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    saveButton.disabled = value;
    testButton.disabled = value;
    if (clearKeyButton) {
      clearKeyButton.disabled = value || currentProvider() === "mock";
    }
  };

  providerSelect.addEventListener("change", () => {
    const provider = currentProvider();
    // Clear the base URL when it merely repeated the previous provider's
    // default, so switching providers does not silently keep the old endpoint.
    const value = baseUrlInput.value.trim();
    const oldDefault = getDefaultBaseUrl(lastProvider);
    if (!value || value === oldDefault) {
      baseUrlInput.value = "";
    }
    lastProvider = provider;
    applyProviderHints();
    setStatus("");
    void refreshKeyHelp();
  });

  saveButton.addEventListener("click", () => {
    if (busy) return;
    setBusy(true);
    setStatus("Saving…", "busy");
    void (async () => {
      try {
        await persistForm();
        setStatus("Settings saved.", "ok");
      } catch (error) {
        setStatus(friendlyError(error), "error");
      } finally {
        setBusy(false);
      }
    })();
  });

  clearKeyButton?.addEventListener("click", () => {
    if (busy) return;
    const provider = currentProvider();
    if (provider === "mock") return;
    setBusy(true);
    setStatus("Clearing key…", "busy");
    void (async () => {
      try {
        await setApiKey(provider, "");
        keyInput.value = "";
        await refreshKeyHelp();
        setStatus(`Removed the saved key for ${PROVIDER_LABELS[provider]}.`, "ok");
      } catch (error) {
        setStatus(friendlyError(error), "error");
      } finally {
        setBusy(false);
      }
    })();
  });

  testButton.addEventListener("click", () => {
    if (busy) return;
    setBusy(true);
    setStatus("Testing connection…", "busy");
    void (async () => {
      const controller = new AbortController();
      let timedOut = false;
      let apiKeyToRedact = keyInput.value.trim();
      const timer = win.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, TEST_TIMEOUT_MS);
      try {
        // Save first so the panel uses exactly what was tested.
        await persistForm();
        const configValues = await providerFromForm();
        apiKeyToRedact = configValues.apiKey || apiKeyToRedact;
        const provider = createProvider(configValues);
        await provider.testConnection(controller.signal);
        setStatus(
          `Connection succeeded with ${PROVIDER_LABELS[configValues.provider]}. Settings saved.`,
          "ok",
        );
      } catch (error) {
        if (timedOut) {
          setStatus(
            `The connection test timed out after ${TEST_TIMEOUT_MS / 1000} seconds. Check the base URL and your network.`,
            "error",
          );
        } else {
          setStatus(friendlyError(error, apiKeyToRedact), "error");
        }
      } finally {
        win.clearTimeout(timer);
        setBusy(false);
      }
    })();
  });

  loadIntoForm();
  setStatus(
    `Build ${version} · Settings are stored in this Zotero profile.`,
  );
}

// The pane script is evaluated before its markup is inserted; see start().
const prefsWindow = window as unknown as Window & { document: Document };
if (prefsWindow?.document) {
  start(prefsWindow);
}

