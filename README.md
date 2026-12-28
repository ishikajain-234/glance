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
   - Network-level third-party tracker blocker (`webRequest.onBeforeRequest` + `data/trackers.txt`) showing per-tab blocked domains, inline Omnibar Shield counter, global toggle, and per-site override + 1-click **Clear Site Data**.
   - Strict `certificate-error` TLS validation (never bypasses invalid certs), `HTTPS`/`HTTP` Omnibar indicator, intrusive pop-up burst limiter & counter, risky executable download warning (`.dmg`/`.pkg`/`.sh`/`.exe`), and deny-by-default permissions with per-tab blocked permission tracking.
   - **Browser Fingerprint Defense**, **Named Cookie Containers** (`Work`, `Shopping`, `Research`), and **Proxy / Tor SOCKS5 Switching** (`ses.setProxy` with `<local>` bypass for local Ollama).
   - Global `app.enableSandbox()`, zero preload privileges on web tabs, strict shell CSP, navigation guards, IPC sender validation, PII redaction, Consent Preview, and macOS Keychain encryption (`safeStorage`).
3. **Resource Management**
   - Automatic idle tab sleeping (`wc.close()`), measuring real RAM freed via `app.getAppMetrics()`.
4. **Zero-Key Local AI, Multi-Tab Research & CLI-Agent-First Architecture**
   - **Zero-key local AI via Ollama (`127.0.0.1:11434`)** by default (multi-turn memory, `qwen2.5-coder` / `llama3.2` tool calling + JSON text fallback), offline extractive page summaries, and optional Gemini API key failover (`429`/`503` + `:generateContent`).
   - Conversational **Chat** with quick prompt chips, one-click **Copy**, Markdown rendering, multi-tab comparison, and clickable `[n]` citations.
   - **Concurrent AI Agents** in isolated `agent-<id>` tabs (`click`, `type`, `select`, `press_key`, `wait`, `scroll`, `open_url`, `back`, `ask_human`, `done`), snapshot diffs, prompt-injection scan, risky-action **Allow / Deny**, Pause/Resume/Stop, and `"open ..."` / `"search for ..."` quick-nav.
   - **CLI-Agent-First Bridge:** Authenticated `127.0.0.1` bridge + **16-tool MCP server** (`glance-mcp`) + zero-dependency shell CLI (`glance-cli` with multi-tab isolation, `extract` Markdown, `console`, `seo`, `screenshot` PNGs, and UI **Pause CLI** kill-switch + live activity feed).
5. **On-Page SEO Inspector & Zero-Key Voice Agent + Live Captions**
   - **SEO Audit ([seo.ts](file:///Users/ishikajain/Projects/glance/src/main/seo.ts)):** `0–100` scoring across `<title>`, `<meta description>`, canonical, H1/H2/H3 structure, image `alt` coverage, viewport/lang, OpenGraph/Twitter tags, JSON-LD schema, and local Ollama AI SEO fix suggestions — also available via `glance-cli seo` and `browser_seo` MCP tool.
   - **Zero-Key Voice Agent & Live Captions ([voice.ts](file:///Users/ishikajain/Projects/glance/src/main/voice.ts)):** Offline macOS `/usr/bin/say` TTS, zero-token voice browser command router, local WebAudio RMS mic meter + optional offline `whisper-cli` transcription, and real-time `CC` live captions extracted directly from HTML5 `<video>` / YouTube subtitles with 1-click Ollama summarization.

---

## Quick Start

```bash
cd ~/Projects/glance
npm install
npm run build
npm test
npm start
```

### Using Glance with AI CLI Agents (while Glance is running)
```bash
# 1) MCP stdio integration (Claude Code / Gemini CLI / Codex)
claude mcp add glance -- node /Users/ishikajain/Projects/glance/dist/src/mcp/server.js

# 2) Direct terminal CLI for shell-based agents
node /Users/ishikajain/Projects/glance/dist/src/cli/glance-cli.js new https://news.ycombinator.com
node /Users/ishikajain/Projects/glance/dist/src/cli/glance-cli.js extract
node /Users/ishikajain/Projects/glance/dist/src/cli/glance-cli.js console
node /Users/ishikajain/Projects/glance/dist/src/cli/glance-cli.js screenshot page.png
```

## Documentation
- [docs/EXPLAINED.md](docs/EXPLAINED.md) — module-by-module walkthrough of every file
- [docs/DECISIONS.md](docs/DECISIONS.md) — architectural choices, trade-offs, and limitations
- [docs/SECURITY.md](docs/SECURITY.md) — threat model and Electron security controls
- [docs/INTERVIEW.md](docs/INTERVIEW.md) — interview Q&As to defend every line
