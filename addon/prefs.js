// Provider selection: mock | openai | compatible | gemini | anthropic
pref("provider", "mock");
// Empty means "use the provider's default base URL".
pref("baseUrl", "");
pref("model", "mock-model");
pref("maxOutputTokens", 1024);
// Side panel state, persisted per profile.
pref("panelCollapsed", false);
pref("panelWidth", 380);
