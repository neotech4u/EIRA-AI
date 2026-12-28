// Provider selection: mock | openai | compatible | gemini | anthropic
pref("provider", "mock");
// Empty means "use the provider's default base URL".
pref("baseUrl", "");
pref("model", "mock-model");
pref("maxOutputTokens", 1024);
// Side panel state, persisted per profile.
pref("panelCollapsed", false);
pref("panelWidth", 380);
// Organize settings (suggest-only default; auto-file is opt-in).
pref("organizeMode", "suggest");
pref("organizeThreshold", 80);
pref("organizeMaxTags", 3);
// Discover settings (optional contact email for OpenAlex/Crossref/Unpaywall).
pref("discoverEmail", "");
pref("discoverUseOpenAlex", true);
pref("discoverUseCrossref", true);
pref("discoverUseArxiv", true);
// Companion personality setting (suppresses greetings/contextual bubbles when true).
pref("quietMode", false);
// Focus timer duration preference (minutes) and active/paused session snapshot.
pref("focusMinutes", 25);
pref("shortBreakMinutes", 5);
pref("longBreakMinutes", 15);
pref("focusSessionJson", "");
