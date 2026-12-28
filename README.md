<p align="center">
  <img src="eira-icon-transparent.png" alt="EIRA AI logo" width="120" />
</p>

<h1 align="center">EIRA AI</h1>

<p align="center">
  A <strong>Zotero 11</strong> AI research workspace with a persistent side panel for reading, organizing, and discovering papers — shipped as a single <code>.xpi</code> with no backend, no accounts, and no telemetry.
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#roadmap-planned-features">Roadmap</a> ·
  <a href="#install">Install</a> ·
  <a href="#build--test">Build &amp; Test</a> ·
  <a href="#compatibility--license">License</a>
</p>

---

## Screenshots

<p align="center">
  <img src="https://github.com/user-attachments/assets/a539a3af-ffc2-42d7-9bf3-f2a5bd4f9d9b" alt="EIRA AI in Zotero 11 — Screenshot 1" width="900" />
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/0d56b790-70d7-45e6-a3b9-e213a31ba289" alt="EIRA AI Side Panel" width="320" />
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/79c309fc-3218-4f58-821f-2b67bed853fc" alt="EIRA AI in Zotero 11 — Screenshot 2" width="900" />
</p>

## Features

### Persistent Side Panel

- **Always-available right dock** shared across library tabs and PDF reader tabs in each Zotero main window (stays outside `#tabs-deck`).
- **Resizable & collapsible** with saved width and collapsed state, toggled from the **`✦`** button in the tabs toolbar.
- **Animated EIRA AI companion** built from the EIRA robot icon that reacts to **idle**, **working** (Ask streaming, Organize classifying, or Discover searching), and **error** states, respecting `prefers-reduced-motion`.
- Styled with Zotero light/dark theme variables.

### Ask (Read & Ask)

- **PDF reader text selection:** Select text in a PDF and click **`✦ Ask AI`** in the official reader popup to attach the passage, page label, and parent paper metadata without auto-sending.
- **Library context:** Attach selected items via **`＋ Add selected items`** or the **`Ask EIRA AI`** right-click context menu on library rows and item-pane rows (up to 6 removable context chips).
- **Context preview:** Toggle **`What will be sent?`** to inspect the exact system prompt and fenced `<source>` blocks before submitting.
- **Real-time streaming & safe Markdown:** Streams provider responses incrementally and renders Markdown safely via `DOMParser` with a strict tag/attribute allowlist (inline code spans are protected from bold/link formatting).
- **Controls & quick actions:** One-click prompt chips (*Explain*, *Summarize*, *Key findings*, *Define terms*, *Critique methodology*) appear above the composer when context is attached. Stop mid-stream, **`↻ Retry`** failed/stopped replies, start **`New chat`**, and use per-message **`Copy`** (`Copied ✓`) and **`Save as note`** buttons on every completed assistant response (saves as a child note of the attached paper, or as a standalone note).
- **Persistent chat history:** Saves Ask threads locally in your Zotero profile (`eira-ai/conversations/*.json`, up to 50 threads) so conversations survive restarts. Open the **`◷`** History drawer in the header to switch between saved threads or delete them.
- Preserves your draft question when adding additional reader selections.

### Organize (Collections & Tags)

- **Scan & classify:** **`Scan unfiled PDFs`** finds up to 15 unfiled regular items with PDF attachments, or use **`Organize selected`** for any chosen items. Runs serially with progress and **`Stop`**.
- **Suggest-first workflow:** Defaults to **`Suggest only`** review mode; optional opt-in **`Auto-file high confidence`** applies automatically _only_ to existing collections that meet your confidence threshold and lead margin over the alternative. **New collections are never created automatically.**
- **Code-enforced invariants:** Validates structured AI output against your live Zotero collection tree and rejects invented folder paths.
- **Reusable tags:** Adds manual tags only (type `0`), reuses existing tag casing, deduplicates near-duplicates (case/space/hyphen/underscore), excludes generic words and years, and enforces your max-tag cap (1–6, default 3).
- **Full control & Undo:** Pick a different folder from an inline dropdown, **`Accept`**, **`Create & Accept`** (when a new folder is suggested), or **`Dismiss`**. **`Recent changes`** lets you **`Undo`** filing and removes only tags EIRA AI added.
- **New-item notice:** Watches added items via `Zotero.Notifier` and prompts you to review instead of making background API calls automatically.

### Discover (Literature Search & Import)

- **Real scholarly databases:** Searches **OpenAlex**, **Crossref**, and **arXiv** directly (each toggleable in Settings), plus optional **Unpaywall** lookup for legal open-access PDFs when a contact email is set.
- **Optional AI assistance:** Expands your question into concise search queries (gracefully falling back to your raw query) and optionally reranks up to 20 results with one-line relevance notes. **AI never invents papers** — only API-returned records can be imported.
- **Deduplication & status badges:** Merges records by DOI/normalized title, flags papers **`In library`**, and displays source, **`OA PDF`**, and citation-count badges.
- **Safe import:** Checks for library duplicates before creating an item, downloads only HTTPS open-access PDFs (40 MB limit, verified `%PDF-` magic header), falls back to metadata-only if no valid OA PDF is available, and provides **`Open ↗`** and **`Ask AI`** shortcuts.

### AI Providers & Settings

Configure everything under **Edit → Settings → EIRA AI**:

| Provider              | API                                        | Default Base URL                                                                                     |
| --------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| **OpenAI**            | Responses API (`/responses`)               | `https://api.openai.com/v1`                                                                          |
| **OpenAI-compatible** | Chat Completions (`/chat/completions`)     | `https://openrouter.ai/api/v1` (supports OpenRouter, Groq, Together, DeepSeek, LM Studio, Ollama, …) |
| **Google Gemini**     | `generateContent` / `streamGenerateContent` | `https://generativelanguage.googleapis.com/v1beta`                                                   |
| **Anthropic Claude**  | Messages API (`/messages`)                 | `https://api.anthropic.com/v1`                                                                       |
| **Mock / demo**       | Local (no network, no API key)             | —                                                                                                    |

- **Provider resilience:** Plain `fetch` adapters with no vendor SDKs; Gemini includes automatic fallback from stalled SSE streams to non-streaming `:generateContent`, leading `models/` normalization, and clear `MAX_TOKENS`/safety errors. Anthropic normalizes leading-assistant and consecutive same-role turns.
- **Settings controls:** Provider, base URL, model ID, API key save/clear, **`Test connection`**, max output tokens, Organize mode/threshold/max tags, Discover contact email, and database toggles.
- **Zotero 11 compatibility:** Sandbox-safe timers (`Timer.sys.mjs`), cross-realm Web globals (`AbortController`, `DOMException`, `fetch`, etc.), lazy item data loading (`loadDataType`), live settings sync across the preferences and main-window bundles, and automatic in-app updates via `update.json`.

### Privacy & Security

- **Direct-to-provider:** No backend server, no accounts, no telemetry.
- **Secure key storage:** API keys are stored in Zotero's Login Manager via async APIs (never in preferences, logs, or chat messages) and redacted from error messages.
- **Transport safety:** Requires `https://`; plain `http://` is permitted only for local servers (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
- **Prompt-injection fencing:** Quoted passages and paper metadata are wrapped in `<source>` tags and treated as untrusted data.
- **Legal open access only:** No paywall bypassing or publisher scraping.

## Roadmap (Planned Features)

Planned features we aim to bring in future releases:

### Quick Wins

- [x] **Persistent chat history:** Save Ask threads locally in the Zotero profile (`eira-ai/conversations/*.json`) with a thread switcher and delete controls so conversations survive restarts.
- [x] **Quick-action chips in Ask:** One-click prompts (*Explain*, *Summarize*, *Key findings*, *Define terms*, *Critique methodology*) right above the composer when a PDF passage is attached.
- [x] **Per-message actions:** **Copy** and **Save as note** buttons on every assistant response (not just the latest reply).
- [ ] **Live model picker in Settings:** A **Fetch models** button using each provider's `/models` endpoint so users can pick models instead of typing exact IDs manually.
- [x] **In-app auto-updates (`update.json`):** Publish `update.json` to a `release` tag in [`.github/workflows/release.yml`](.github/workflows/release.yml) so Zotero 11 notifies users of new releases automatically.

### Deeper Research Workflows

- [ ] **Full-PDF retrieval with page citations:** Local keyword/BM25 retrieval over Zotero's cached full-text PDF content so Ask can answer from any section, table, or conclusion with `[p. X]` citations.
- [ ] **Multi-paper comparison table:** Select 2–5 library items to generate a structured comparison matrix (Research Question, Method, Dataset, Key Findings, Limitations) exportable to a Zotero note, Markdown, or CSV.
- [ ] **Organize enhancements:**
  - Short per-collection descriptions in Settings to guide classification accuracy.
  - Persisted processed/dismissed item tracking so re-scans skip already-reviewed papers across restarts.
  - Multi-select **Bulk Accept** for high-confidence suggestions.
  - Collection path filtering and *"Always file this journal/tag here"* rules.
- [ ] **Discover enhancements:**
  - **Find similar papers** from a library item's context menu (seed-paper search).
  - **Year range** and **Open Access only** filters.
  - **PubMed / Europe PMC** source for biomedical and life-science literature.
  - Multi-select batch import with an optional handoff to **Organize**.

### Future / Nice-to-Have

- [ ] **PDF figure & equation vision Q&A:** Send cropped figures, tables, or equations from the PDF reader to multimodal models (Gemini, OpenAI, Claude).
- [ ] **Annotation context toggle & token estimate:** Optionally attach existing PDF highlights/annotations as context chips, with an approximate token/cost indicator per request.

## Install

1. Download `eira-ai.xpi` from [GitHub Releases](https://github.com/neotech4u/EIRA-AI/releases):
   - **Stable (recommended):** [EIRA AI `v0.1.21`](https://github.com/neotech4u/EIRA-AI/releases/tag/v0.1.21) — verified in Zotero 11; includes persistent chat history, quick-action chips, per-message Copy/Save, 9-state companion poses, contextual speech bubbles, click interaction, and Quiet Mode ([direct download](https://github.com/neotech4u/EIRA-AI/releases/download/v0.1.21/eira-ai.xpi))
   - **Beta (pre-release):** [EIRA AI `v0.1.22-beta.2`](https://github.com/neotech4u/EIRA-AI/releases/tag/v0.1.22-beta.2) — adds the Focus & Break Timer cycle (short/long/custom breaks, completion offers, skip/reset cycle, safe restart recovery, and companion break reactions) ([direct download](https://github.com/neotech4u/EIRA-AI/releases/download/v0.1.22-beta.2/eira-ai.xpi))
   - **Previous stable:** [EIRA AI `v0.1.20`](https://github.com/neotech4u/EIRA-AI/releases/tag/v0.1.20) ([direct download](https://github.com/neotech4u/EIRA-AI/releases/download/v0.1.20/eira-ai.xpi))
2. In Zotero 11, open **Tools → Plugins → gear menu → Install Plugin From File…** and select `eira-ai.xpi`.
3. Open **Edit → Settings → EIRA AI** to choose a provider (or select **Mock / demo** to try the interface without an API key).

> **Tip for Gemini users:** Use a fast model ID such as `gemini-3.5-flash` (or `gemini-2.5-flash-lite`) and set **Maximum output tokens** to `2048`–`4096` so thinking models have enough room to finish their answer.

## Build & Test

```bash
npm ci
npm run test:unit
npm run build
npx eslint .
```

On Windows PowerShell, use `npm.cmd` in place of `npm`.

The installable XPI is generated at:

```text
.scaffold/build/eira-ai.xpi
```

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml), which runs the unit tests, builds `eira-ai.xpi`, attaches it to the corresponding GitHub Release, and updates the Zotero auto-update manifest (`update.json` / `update-beta.json`) on the `release` tag.

## Compatibility & License

- **Target:** Zotero 11 (`11.0`–`11.*`)
- **License:** [AGPL-3.0-or-later](LICENSE)
