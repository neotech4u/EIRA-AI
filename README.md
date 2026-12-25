# EIRA AI

EIRA AI is a Zotero 11 AI research workspace with a persistent side panel.

## Current features

- Ask questions about selected PDF text or attached library items.
- Stream responses from OpenAI, OpenAI-compatible endpoints, Gemini, Anthropic, or the built-in Mock provider.
- Store API keys in Zotero's login manager.
- Save answers as Zotero notes.
- Preview the context that will be sent before submitting.

The Organize and Discover tabs are scaffolded for the next milestones.

## Build

```powershell
npm.cmd install
npm.cmd run test:unit
npm.cmd run build
```

The installable XPI is generated at:

```text
.scaffold/build/eira-ai.xpi
```

EIRA AI targets Zotero 11 and is licensed under AGPL-3.0-or-later.

