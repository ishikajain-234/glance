# Glance

**An independent, privacy-first, AI-ready browser built on Chromium (Electron + TypeScript).**

Glance combines a clean, distraction-free browsing experience with built-in tracker blocking, native tab sleeping, conversational AI page chat & multi-tab research, multiple isolated AI agents, and an MCP bridge for external CLI agents (Claude Code / Gemini CLI).

---

## Implemented Features

1. **Everyday Browsing, Unbranded Search & Customizable New Tab**
   - Frameless macOS `hiddenInset` top chrome with crisp monochrome SVG icons, real website favicons, rounded `WebContentsView` viewport (`10px`), and instant local Home page (`home.html`).
   - **Brave-Style New Tab Backgrounds (`✎ Customize`):** Auto · time-of-day sky gradient (blending continuously from dawn through night by default), 6 static gradients, 4 animated **Atmospheres** (`Ocean`, `Desert`, `Forest`, `Rain`) with local synthesized WebAudio ambience, and a live **Ferry Departures** split-flap board displaying top visited sites (never shown in Private tabs).
   - **Glance Search, Smart AI Question Routing & One-Shot Engine Chips:** No third-party search engine sticks. Keyword searches open Glance's own unbranded results page (`search.html` — ad-free, redirect-stripped, with a streamed optional local AI overview and clickable `[1]` citations). Natural-language questions (or `@ai` / `?` prompts) route straight to the local AI drawer with a 1-click **"Search web instead →"** fallback. Both the omnibar dropdown and search page provide per-search one-shot buttons (`Glance`, `✦ AI`, `Google`, `Brave`, `DuckDuckGo`) that never save a sticky default.
   - **Offline Resilience & Glance Dash:** Offline failures load a local error page (`offline.html`) that auto-reloads on reconnect and embeds **Glance Dash**, a one-button endless runner (`Space`/`↑` to jump, `↓` to duck, also available anytime via `Cmd+Shift+G`).
   - Multi-tab browsing, Private tabs (`private-<id>` RAM-only), Split Screen, Reader Mode (`@mozilla/readability`), Save Page Offline (MHTML), Reopen Closed Tab (`Cmd+Shift+T`), Find in Page (`Cmd+F`), Downloads (`~/Downloads` + Show in Finder), right-click Context Menu, Zoom (`Cmd+=`/`-`/`0`), DevTools (`Cmd+Opt+I`).
2. **Privacy & Security**
   - Network-level third-party tracker blocker (`webRequest.onBeforeRequest` + `data/trackers.txt`) showing per-tab blocked domains, inline Omnibar Shield counter, global toggle, and per-site override + 1-click **Clear Site Data**.
   - Strict `certificate-error` TLS validation (never bypasses invalid certs), `HTTPS`/`HTTP` Omnibar indicator, intrusive pop-up burst limiter & counter, risky executable download warning (`.dmg`/`.pkg`/`.sh`/`.exe`), and deny-by-default permissions with per-tab blocked permission tracking.
   - **Browser Fingerprint Defense**, **Named Cookie Containers** (`Work`, `Shopping`, `Research`), and **Proxy / Tor SOCKS5 Switching** (`ses.setProxy` with `<local>` bypass for local Ollama).
   - Global `app.enableSandbox()`, zero preload privileges on web tabs, strict shell CSP, navigation guards, IPC sender validation, PII redaction, Consent Preview, and macOS Keychain encryption (`safeStorage`).
3. **Resource Management**
   - Automatic idle tab sleeping (`wc.close()`), measuring real RAM freed via `app.getAppMetrics()`.
4. **Zero-Key Local AI, Vector RAG, MLX LoRA Pipeline & CLI-Agent-First Architecture**
   - **Zero-key local AI via Ollama (`127.0.0.1:11434`)** by default (streaming replies, multi-turn memory, MLX-LoRA fine-tuned `glance-ai` [6/6 on `scripts/eval_ai.py` including prompt-injection resistance] and `glance-agent` [12/14 unseen tool-use benchmark, 100% on real webpages], local `nomic-embed-text` Vector RAG chunk ranking, reproducible MLX LoRA pipelines in `scripts/`), offline extractive page summaries, and optional Gemini API key failover (`429`/`503` + `:generateContent`).
   - Conversational **Chat** with quick prompt chips, one-click **Copy**, Markdown rendering, multi-tab comparison, and clickable `[n]` citations.
   - **Concurrent AI Agents** in isolated `agent-<id>` tabs (`click`, `type`, `select`, `press_key`, `wait`, `scroll`, `open_url`, `back`, `ask_human`, `done`), open Shadow DOM + cross-origin `<iframe>` support, background-tab execution without stealing focus, snapshot diffs, prompt-injection scan, risky-action **Allow / Deny**, Pause/Resume/Stop, and `"open ..."` / `"search for ..."` quick-nav.
   - **CLI-Agent-First Bridge & 7-Layer Security Stack:** Authenticated `127.0.0.1` bridge (constant-time auth, Origin block, SSRF & redirect firewall, secret/PII scrubbing, human-in-the-loop approval gate, rate limit & tab mutex, `~/.glance/cli-audit.jsonl`) + **26-tool MCP server** (`glance-mcp`) + zero-dependency shell CLI (`glance-cli` with headless auto-launch daemon, named persistent dev profiles `--profile <name>`, `snapshot --diff`, `network --failed`, `hover`, `dblclick`, `drag`, `upload`, `viewport`, `pdf`, `eval`, `extract`, `console`, `seo`, `screenshot`, and UI **Pause CLI** kill-switch).
5. **Command Palette, On-Page SEO Inspector & Zero-Key Voice Agent + Live Captions**
   - **`⌘K` Command Palette & Decluttered Chrome:** Minimalist top chrome with native container/tools menus, 2px loading shimmer, and floating `⌘K` (`>`) Command Palette for instant keyboard access to every browser feature.
   - **SEO Audit ([seo.ts](src/main/seo.ts)):** `0–100` scoring across `<title>`, `<meta description>`, canonical, H1/H2/H3 structure, image `alt` coverage, viewport/lang, OpenGraph/Twitter tags, JSON-LD schema, and local Ollama AI SEO fix suggestions — also available via `glance-cli seo` and `browser_seo` MCP tool.
   - **Zero-Key Voice Agent & Live Captions ([voice.ts](src/main/voice.ts)):** Offline macOS `/usr/bin/say` TTS, zero-token voice browser command router, local WebAudio RMS mic meter + optional offline `whisper-cli` transcription, and real-time `CC` live captions extracted directly from HTML5 `<video>` / YouTube subtitles with 1-click Ollama summarization.

---

## Quick Start

```bash
git clone https://github.com/ishikajain-234/glance.git
cd glance
npm install
npm run build
npm test          # 71/71 unit & integration tests
npm start
```

### Using Glance with AI CLI Agents (auto-launches headless daemon if GUI isn't running)
```bash
# 1) MCP stdio integration (Claude Code / Gemini CLI / Codex)
claude mcp add glance -- node ./dist/src/mcp/server.js

# 2) Direct terminal CLI for shell-based agents
node ./dist/src/cli/glance-cli.js new https://news.ycombinator.com
node ./dist/src/cli/glance-cli.js snapshot --diff
node ./dist/src/cli/glance-cli.js extract
node ./dist/src/cli/glance-cli.js network --failed
node ./dist/src/cli/glance-cli.js screenshot page.png
```

## Documentation
- [docs/EXPLAINED.md](docs/EXPLAINED.md) — module-by-module walkthrough of every file
- [docs/DECISIONS.md](docs/DECISIONS.md) — architectural choices, trade-offs, and limitations
- [docs/SECURITY.md](docs/SECURITY.md) — threat model and Electron security controls
- [docs/INTERVIEW.md](docs/INTERVIEW.md) — interview Q&As to defend every line
