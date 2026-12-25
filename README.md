# Glance

**An independent, privacy-first, AI-ready browser built on Chromium (Electron + TypeScript).**

Glance brings everyday browsing, privacy enforcement, resource management, multi-tab research, live captions, voice control, and multiple concurrent AI agents into one user-controlled workspace — plus an MCP bridge so external CLI agents (Claude Code, Gemini CLI) can also drive isolated Glance tabs.

---

## Core Pillars & Implemented Features

1. **Everyday Browsing & Arc-Inspired UI**
   - Frameless macOS `hiddenInset` window, collapsible left sidebar (`Cmd+S`), rounded `WebContentsView` viewport (`setBorderRadius(12)`), instant local Home page (`home.html`).
   - Multi-tab bar, Workspaces (`All`, `Work`, `Study`, `Personal`), Bookmarks (`☆`/`★`), History (never records Private or Agent tabs), sidebar search filter, keyboard shortcuts (`Cmd+T`, `Cmd+Shift+N`, `Cmd+W`, `Cmd+L`, `Cmd+J`, `Cmd+S`).
   - Selectable search engine (`Brave`, `DuckDuckGo`, `Google`) with `session.preconnect` socket warming and live `⚡ ms` load timing.
2. **Privacy & Security**
   - Built-in third-party ad/tracker blocker (`webRequest.onBeforeRequest` + `data/trackers.txt`) with per-tab `🛡` counter, global toggle, and per-site allowlist.
   - Memory-only Private tabs (`private-<id>`) and isolated Agent partitions (`agent-<id>`).
   - Global `app.enableSandbox()`, zero preload and zero Node access on web tabs, strict shell CSP, deny-by-default permissions, navigation/popup guards, IPC sender validation.
   - PII redaction (`[EMAIL]`, `[PHONE]`, Luhn `[CARD]`) + Consent Preview before any AI call + `store: false` + macOS Keychain encryption (`safeStorage`).
3. **Resource Management**
   - Automatic tab sleeping (`💤`): destroys idle renderer processes (`wc.close()`) and measures real RAM freed via `app.getAppMetrics()` (skips active, audible, and agent tabs).
4. **AI Research, Live Captions & Voice Agent**
   - Task-based Gemini model orchestration + automatic multi-model failover (`429`/`503` + `:generateContent` fallback).
   - Single-page **Ask / Summarize** and **Multi-Tab Research** with clickable `[n]` citations.
   - **Live Captions (`💬 CC`)** on active tab audio via `setDisplayMediaRequestHandler`, local RMS Voice Activity Detection (skips silence = `0` tokens), and 16kHz mono WAV compression.
   - **Voice Agent (`🎙 Voice`)** with deterministic `0`-LLM-token routing for browser commands + free browser `speechSynthesis` replies.
5. **Concurrent Multi-Agent Ecosystem & CLI/MCP Bridge**
   - Run multiple independent AI agents concurrently in isolated `🤖` tabs (`click`, `type`, `select`, `scroll`, `open_url`, `back`, `ask_human`, `done`), with snapshot diffs, prompt-injection scanner, risky-action human approval, Pause/Resume/Stop, and token meter.
   - Authenticated localhost bridge (`127.0.0.1`) + zero-dependency MCP stdio server (`dist/src/mcp/server.js`) for Claude Code / Gemini CLI.

---

## Quick Start

```bash
cd ~/Projects/glance
npm install
npm run build
npm test
npm start
```

### Connecting Claude Code via MCP (while Glance is running)
```bash
claude mcp add glance -- node /Users/ishikajain/Projects/glance/dist/src/mcp/server.js
```

## Documentation
- [docs/EXPLAINED.md](docs/EXPLAINED.md) — module-by-module walkthrough of the codebase
- [docs/DECISIONS.md](docs/DECISIONS.md) — architectural choices, trade-offs, and alternatives
- [docs/SECURITY.md](docs/SECURITY.md) — threat model and Electron security controls
- [docs/INTERVIEW.md](docs/INTERVIEW.md) — 20 interview Q&As to defend every line
