import { config } from "../package.json";

/** ID of the preference pane registered with Zotero.PreferencePanes. */
export const PREF_PANE_ID = `${config.addonRef}-pane`;

/** Zotero preference pane element ids (see addon/content/preferences.xhtml). */
export const PREF_UI_IDS = {
  root: `${config.addonRef}-prefs`,
  provider: `${config.addonRef}-provider`,
  providerHelp: `${config.addonRef}-provider-help`,
  baseUrl: `${config.addonRef}-base-url`,
  model: `${config.addonRef}-model`,
  modelHelp: `${config.addonRef}-model-help`,
  apiKey: `${config.addonRef}-api-key`,
  keyHelp: `${config.addonRef}-key-help`,
  clearKey: `${config.addonRef}-clear-key`,
  maxTokens: `${config.addonRef}-max-tokens`,
  save: `${config.addonRef}-save`,
  test: `${config.addonRef}-test`,
  status: `${config.addonRef}-settings-status`,
} as const;
