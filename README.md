# Glance

**An independent, privacy-first, AI-ready browser built on Chromium (Electron + TypeScript).**

Glance combines a clean, distraction-free browsing experience with built-in tracker blocking, native tab sleeping, conversational AI page chat & multi-tab research, multiple isolated AI agents, and an MCP bridge for external CLI agents (Claude Code / Gemini CLI).

---

## Implemented Features

1. **Everyday Browsing & Dia-Inspired UI**
   - Frameless macOS `hiddenInset` top chrome with crisp monochrome SVG icons, real website favicons, rounded `WebContentsView` viewport (`10px`), and instant local Home page (`home.html`).
   - Multi-tab browsing, Private tabs (`private-<id>` RAM-only), Reopen Closed Tab (`Cmd+Shift+T`), Find in Page (`Cmd+F` with match count), Downloads (`~/Downloads` + Show in Finder), right-click Context Menu (Back, Forward, Reload, Open Link in New Tab, Copy/Paste, Inspect Element), Zoom (`Cmd+=`/`-`/`0`), DevTools (`Cmd+Opt+I`).
   - Selectable search engine (`Brave`, `DuckDuckGo`, `Google`) with `session.preconnect` socket warming and load timing.
2. **Privacy & Security**
   - Network-level third-party tracker blocker (`webRequest.onBeforeRequest` + `data/trackers.txt`) with inline Omnibar Shield counter, global toggle, and per-site override.
   - Global `app.enableSandbox()`, zero preload and zero Node access on web tabs, strict shell CSP, deny-by-default permissions, navigation/popup guards, IPC sender validation.
   - PII redaction (`[EMAIL]`, `[PHONE]`, Luhn `[CARD]`), Consent Preview before sending, `store: false`, and macOS Keychain API key encryption (`safeStorage`).
3. **Resource Management**
   - Automatic idle tab sleeping (`wc.close()`), measuring real RAM freed via `app.getAppMetrics()`.
4. **Zero-Key Local AI, Multi-Tab Research, Concurrent Agents & MCP Bridge**
   - **Zero-key local AI via Ollama (`127.0.0.1:11434`)** by default (auto-detecting local chat/tool models like `llama3.2` and `qwen2.5-coder`), plus offline extractive page summaries and optional Gemini API key support with `429`/`503` failover.
   - Conversational **Chat** with safe Markdown rendering, multi-tab comparison, and clickable `[n]` citations.
   - **Concurrent AI Agents** in isolated `agent-<id>` tabs (`click`, `type`, `select`, `scroll`, `open_url`, `back`, `ask_human`, `done`), snapshot diffs, prompt-injection scan, risky-action **Allow / Deny** gates, Pause/Resume/Stop, and deterministic `"open gmail"` quick-nav.
   - Authenticated `127.0.0.1` localhost bridge + zero-dependency stdio MCP server (`dist/src/mcp/server.js`).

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
- [docs/EXPLAINED.md](docs/EXPLAINED.md) — module-by-module walkthrough of every file
- [docs/DECISIONS.md](docs/DECISIONS.md) — architectural choices, trade-offs, and limitations
- [docs/SECURITY.md](docs/SECURITY.md) — threat model and Electron security controls
- [docs/INTERVIEW.md](docs/INTERVIEW.md) — interview Q&As to defend every line
