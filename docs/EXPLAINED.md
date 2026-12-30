# Glance — Code Walkthrough (`EXPLAINED.md`)

This document grows after every milestone so you understand **every file and line** in Glance and can defend each design choice.

---

## Day 1: Hardened Browser Foundation

### 1. Why three separate TypeScript targets?
- **Main process (`src/main/main.ts`, `src/main/security.ts`)**: Runs in trusted Node.js. It creates windows, touches the OS, and enforces security rules.
- **Preload (`src/preload/preload.ts`)**: Runs inside the UI shell's renderer process *before* the UI script loads. Electron gives it access to `ipcRenderer` and `contextBridge` so it can expose a tiny, safe `window.glance` API.
- **Renderer (`src/renderer/ui.ts`)**: Runs in a sandboxed browser context (`tsconfig.renderer.json` emits standard ES module JS for `<script type="module">`). It has **zero** access to Node.js (`require`, `fs`, `process`).

### 2. `src/shared/url.ts`
- `isSafeWebUrl(rawUrl)`: Uses the standard `new URL(...)` parser and allows **only** `http:` and `https:`. This blocks `javascript:`, `file://`, and `data:` from ever being loaded into a web tab.
- `toUrl(input)`: Converts address-bar input into a safe destination:
  1. Valid `http://` or `https://` passes through.
  2. `localhost` (with optional `:port` and `/path`) upgrades to `http://` — checked *before* the `<scheme>:` check because `localhost:3000` looks like a URL scheme to a regex!
  3. Any other `scheme:...` (like `javascript:alert(1)` or `file:///etc/passwd`) is treated as a DuckDuckGo search query instead of executed.
  4. Domain-like strings (`wikipedia.org`) upgrade to `https://`.
  5. Everything else becomes a DuckDuckGo search.

### 3. `src/main/security.ts`
- `enableGlobalSecurity(app)` calls `app.enableSandbox()` **before** `app.whenReady()`, forcing Chromium's OS sandbox on all renderers.
- `shellPreferences(preloadPath)` vs `webTabPreferences(partition)`:
  - Both enforce `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false`.
  - **Only** the shell gets `preload`. Remote web tabs get **no preload**, so a website cannot even see `window.glance`.
- `isTrustedShellSender` & `assertTrustedIpc`: Every `ipcMain.handle` checks `event.senderFrame?.url` against our local `index.html` `file://` URL. Even if an attacker somehow triggered IPC from a web tab, it throws before doing anything.
- `hardenSession(ses, isShellSession)`:
  - Calls `ses.setPermissionRequestHandler` to deny camera, mic, geolocation, notifications, etc. by default.
  - On the shell session, injects `Content-Security-Policy` (`default-src 'self'; script-src 'self'; ...; connect-src 'none'`) so our UI cannot run injected inline scripts or call external URLs.
- `installWebContentsGuards`:
  - Blocks `<webview>` (`will-attach-webview`).
  - Prevents the UI shell from ever navigating away to a remote URL, and blocks web tabs from navigating to non-HTTP(S) schemes.
  - Denies unmanaged `window.open()` popups and routes safe `http(s)` links internally.

### 4. `src/preload/preload.ts`
- Calls `contextBridge.exposeInMainWorld('glance', { ... })` to expose exactly 6 methods (`navigate`, `back`, `forward`, `reload`, `getState`, `onStateChange`). It does **not** expose `ipcRenderer` directly — otherwise any bug in the UI could invoke arbitrary IPC channels.

### 5. `src/main/main.ts`
- Uses `BaseWindow` + two `WebContentsView` children (replacing the deprecated `BrowserView` API):
  - `shellView` occupies the top `52px` (`TOOLBAR_HEIGHT`).
  - `pageView` occupies `(0, 52, width, height - 52)` using the `persist:main` partition.
- Listens to `resize` to recompute bounds, and forwards navigation events (`did-navigate`, `page-title-updated`, `did-start-loading`, `did-stop-loading`) to the UI.

---

## Day 2 (Feature 3): Multi-Tab Management & Private Tabs

### 1. `src/shared/types.ts`
- Defines `TabMode = 'normal' | 'private' | 'agent'`, `TabInfo`, and `BrowserState`. Because both `main` and `renderer` import this file, TypeScript guarantees they agree on the IPC state shape.

### 2. `src/main/tabs.ts`
- **`partitionForTab(id, mode)`**:
  - `'normal'` uses `'persist:main'` (the `persist:` prefix tells Chromium to save cookies/cache to disk).
  - `'private'` uses `'private-<id>'` (**no** `persist:` prefix, so Chromium holds cookies, storage, and cache in RAM only and discards them when the tab closes).
  - `'agent'` reserves `'agent-<id>'` so future AI agents never touch your personal logins.
- **`nextActiveTabId(order, closedId, currentActiveId)`**: Pure function choosing which tab to focus after closing one (next right tab, else previous left tab, else `null` which triggers a fresh New Tab).
- **`TabManager`**:
  - Keeps one `WebContentsView` per tab, but only attaches the **active** tab's view to `BaseWindow.contentView` (`removeChildView` when switching away, `addChildView` when activating).
  - Why? Removing a view from the window stops it from intercepting clicks or bleeding through, **without** destroying the underlying page process or losing scroll/form state.
  - When a tab is actually closed, `tab.view.webContents.close()` shuts down its renderer process.

### 3. Privacy detail on popups (`src/main/main.ts` + `src/main/security.ts`)
- When a page triggers `window.open(...)`, `installWebContentsGuards` passes `contents.id` so `TabManager.findModeByWebContentsId(sourceWcId)` checks if the popup came from a Private Tab. If so, the new tab also opens in `private` mode — preventing a classic privacy leak where `target="_blank"` escapes incognito into normal storage.

### 4. Keyboard shortcuts (`installMenu` in `src/main/main.ts`)
- Because focus can sit inside the web page (`WebContentsView`) instead of the top toolbar, global shortcuts like `Cmd+T`, `Cmd+Shift+N`, `Cmd+W`, `Cmd+L`, and `Cmd+R` live in the Electron `Menu` accelerators so they work regardless of which view has keyboard focus.

### 5. Real-world login & startup-speed fixes (`cleanUserAgent`, OAuth popups, `home.html`)
- **Why Google/YouTube login failed at first:** Electron's default User-Agent contains `Electron/45.8.2` (and `glance/0.1.0`). Google Accounts (`accounts.google.com`) blocks login requests advertising `Electron/`. `cleanUserAgent()` strips both tokens so sessions present a clean Chromium User-Agent.
- **Why OAuth popups need `action: 'allow'`:** "Sign in with Google" popups often open `about:blank` or a sized window and talk back to the tab via `window.opener`. Denying them breaks login. Instead, `setWindowOpenHandler` allows sized popups and `about:blank` **only** with `overrideBrowserWindowOptions: { webPreferences: webTabPreferences(partition) }` — preserving the sandbox, `nodeIntegration: false`, and no preload.
- **Why new tabs load local `home.html`:** Fetching an external search site on every new tab adds 1–2 seconds of network latency. Loading a local CSP-protected `home.html` (with zero preload and zero Node access) makes startup and `Cmd+T` instant, and you can toggle between Brave Search, DuckDuckGo, and Google in the toolbar.

---

## Day 3: Latency Fixes, Privacy Shield, Keychain Settings & Resource Monitor

### 1. Latency optimizations (`src/shared/url.ts`, `src/main/tabs.ts`)
- **`session.preconnect({ url: searchOrigin(engine), numSockets: 2 })`**: Runs as soon as a tab session starts (and when you switch engines). While you type in `home.html` or the address bar, Chromium warms up DNS + TCP + TLS sockets in the background.
- **Brave Search default + switcher**: Brave Search is privacy-first with fast global CDN edge nodes, while DDG and Google remain 1 click away.
- **Load-time `ms` measurement**: `did-start-loading` → `did-stop-loading` measures real page load time in the bottom status bar so you can compare before/after blocking trackers.

### 2. Privacy Shield (`src/main/privacy.ts` + `data/trackers.txt`)
- **`isTrackerDomain(host, trackers)`**: Walks parent labels right-to-left (`pixel.ads.doubleclick.net` → `ads.doubleclick.net` → `doubleclick.net`) in `O(labels)` time using a `Set<string>`.
- **`isThirdPartyRequest(requestUrl, pageUrl)`** + `resourceType !== 'mainFrame'`: Only blocks third-party tracker subresources (ads/analytics), never main-frame navigations or first-party assets.
- **WebRTC IP leak protection**: Every tab calls `wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` so WebRTC cannot expose your local LAN IP.

### 3. Encrypted Settings (`src/main/settings.ts`)
- Persists search engine, shield toggle, and sleep timeout in `app.getPath('userData')/glance-settings.json`.
- API keys (used on Day 4) are encrypted via Electron's **`safeStorage`** (macOS Keychain) and stored as base64 ciphertext — never plain text.

### 4. Tab Sleeping & Real RAM Meter (`src/main/resources.ts`)
- **`pickTabsToSleep`**: Every 15 seconds checks idle tabs past `sleepMinutes`, skipping the active tab, agent tabs, audible tabs (`isCurrentlyAudible()`), and already sleeping tabs.
- **Real process destruction**: Calling `wc.close()` destroys the tab's Chromium renderer process (unlike simple JS throttling), freeing real RAM. Right before closing it, `ResourceMonitor` records that PID's measured `workingSetSize` from `app.getAppMetrics()` so the status bar reports **measured** MB freed. Clicking a sleeping `💤` tab recreates its `WebContentsView` and reloads its saved URL.

---

## Day 4: Page Understanding, Model Orchestration, Research & Controlled Agent

### 1. PII Redaction (`src/main/redact.ts`)
- Before any page snapshot leaves your computer to Gemini, `redactPii()` masks emails (`[EMAIL]`), phone numbers (`[PHONE]`), and card numbers (`[CARD]`) validated with `passesLuhn()` (so prices like `$1299` or timestamps aren't falsely masked).

### 2. Page Snapshot, Diffs & Prompt-Injection Scanner (`src/main/page-reader.ts`)
- **`collectPageInDom()`**: Runs inside the web tab via `executeJavaScript`. It collects only visible interactive elements, tags each with `data-glance-ref="N"`, and extracts readable text plus samples of hidden DOM elements (`display:none`, `opacity:0`, tiny font).
- **`diffSnapshots(prev, next)`**: On agent steps after step 1, if the URL hasn't changed, sends `+ added` / `- removed` elements instead of re-sending the entire page text — saving tokens per turn.
- **`scanForInjection(snap)`**: Checks visible and hidden text for prompt-injection phrases like *"ignore previous instructions"* and raises a UI warning.

### 3. Task-Based AI Orchestration: Zero-Key Local Ollama + Optional Gemini (`src/main/ai.ts`)
- **Page snapshots, link hints & Markdown export (`src/main/page-reader.ts`)**: `collectPageInDom()` preserves block newlines, tags interactive controls with `[ref]`, attaches link `href` hints and non-password input values, and scans hidden elements for prompt injection. `extractReadableContent()` exports clean Markdown + links for CLI agents and human workflows.
- **Zero-key local default (Ollama at `http://127.0.0.1:11434`):** When no Gemini API key is configured, `detectOllamaModel()` queries `/api/tags` and `pickOllamaModel()` chooses an appropriate local chat model (`llama3.2:3b`/`llama3.2:latest` for chat; `qwen2.5-coder` or `llama3.2:latest` for agent tool calling and research, skipping embedding models). `callOllamaTurn()` sends native multi-turn `messages` to `/api/chat` with `tools`, and `parseOllamaChatResponse()` also parses JSON tool calls (`parseToolCallFromText`) if smaller models emit JSON inside text.
- **Offline extractive fallback (`extractiveSummary` in `src/main/research.ts`):** Even if Ollama is stopped and no Gemini key exists, **Summarize page** produces a quick local bullet summary without failing.
- **Optional Gemini API:** When a key is saved, `runGeminiTurn()` uses `https://generativelanguage.googleapis.com/v1beta/interactions` (`store: false`) with automatic failover across healthy models (`429`/`503` + `:generateContent` fallback):
  - `ask` / `summarize` → `gemini-3.5-flash-lite` (fast, lowest cost)
  - `agent` → `gemini-4-hydrogen` (balanced tool-calling & reasoning)
  - `research` → `gemini-4-neon` (multi-tab synthesis)

### 4. Trusted Actions & Controlled Agent (`src/main/page-actions.ts`, `risk.ts`, `agent.ts`)
- **Trusted events**: Instead of `el.click()`, `clickRef` finds the element's center and dispatches Chromium `sendInputEvent` mouse events (`typeIntoRef` uses `insertText`), which works cleanly on modern React/SPA sites.
- **Safety gates**: Agent runs in its own isolated `agent-<id>` partition (`🤖` tab) so it has **no access** to your personal cookies. `isRiskyAction` pauses for human **Allow / Deny** on purchase/delete/submit/password targets, `ask_human` pauses for logins/CAPTCHAs, and the loop caps at 15 steps with Pause/Resume/Stop.
- **Deterministic quick navigation (`resolveQuickNavigation`)**: Commands like `"open gmail"`, `"go to github.com"`, or `"search for ..."` navigate immediately on Step 0 without burning an LLM call, while `press_key` and `wait` expand built-in agent coverage.

---

## UI Architecture (Dia-Inspired Framing)
- `BaseWindow` uses `titleBarStyle: 'hiddenInset'` with `trafficLightPosition` so macOS window buttons sit inside a clean 2-row top chrome (`40px` tab strip with favicons + `46px` centered omnibar).
- Each web tab `WebContentsView` calls `view.setBorderRadius(10)` and sits inside an `8px` padded frame, expanding to full width when the right AI drawer (`380px`, `Cmd+J`) is closed.
- Everyday essentials live directly on `TabManager`: `page-favicon-updated`, `closedUrls` stack (`Cmd+Shift+T`), `findInPage` (`Cmd+F`), `will-download` (`~/Downloads`), `context-menu` (`Inspect Element`, `Open Link in New Tab`), `zoom`, and `toggleDevTools`.
- **Adjacent `+` tab action**: `.tab-list` uses `flex: 0 1 auto` so `+` and Private Tab stay right next to the last open tab instead of sitting on the far edge.
- **Omnibar Autocomplete (`src/main/suggest.ts`, `src/renderer/suggest.ts`)**: Because HTML dropdowns inside `shellView` would sit behind the active `WebContentsView`, a floating `suggestView` renders suggestions *above* the page without stealing omnibar focus. Opening a blank New Tab focuses `#url-input` (and clicking `#url-input` triggers `focus` suggestions immediately for recent bookmarks & history before typing), merges open tabs/bookmarks/history with Brave/DDG/Google completions, and skips remote queries in Private tabs.
- **General + Page-Aware AI Chat (`src/main/research.ts`)**: When on a real webpage, `<page>` is passed as optional context while still allowing general knowledge, coding, and follow-up questions (with the last 6 chat turns included). When on New Tab (`home.html`), general questions go straight to Gemini with no dummy page restriction.
- `renderMarkdownInto(container, markdown)` safely builds DOM elements (`<p>`, `<ul>`, `<li>`, `<strong>`, `<code>`) without `innerHTML`.

---

## Library, Concurrent Agents & MCP Bridge

### 1. Bookmarks & History (`src/main/library.ts`)
- Persists bookmarks and up to 200 history visits in `glance-library.json`.
- `TabManager` calls `onVisit` **only** when `tab.mode === 'normal'` and `isSafeWebUrl(url)` across `did-navigate`, `did-stop-loading`, and `page-title-updated` (keeping the latest `<title>` while deduplicating URLs) — Private and Agent tabs are **never** written to history.

### 2. Concurrent Multi-Agent Dashboard (`src/main/agent.ts`)
- `AgentController` manages a `Map<string, InternalRun>` so multiple independent agent tabs can run concurrently, each with its own snapshot diff, step count, approval gate, and pause/stop controls.

### 3. CLI-Agent-First Bridge, `glance-cli` & 15-Tool MCP Server (`src/main/mcp-bridge.ts`, `src/mcp/server.ts`, `src/cli/glance-cli.ts`)
- `McpBridgeServer` binds strictly to `127.0.0.1` on an ephemeral port and writes `{ port, token, pid }` to `~/.glance/bridge.json` (`0600`). External CLI agents can target isolated `agent` tabs (`tabId`), create/close isolated tabs, read `extract` Markdown, read tab `console` logs, capture PNG `screenshot`s, wait for dynamic SPA text, and press keys — while **never** accessing personal `normal` or `private` tabs.
- Every CLI call updates `CliBridgeStatus.recentEvents` live in the **Agent** panel, where the user can copy 1-line setup commands (`Copy MCP` / `Copy CLI`) or toggle **Pause CLI** as an instant human kill-switch.
- `src/mcp/server.ts` (`glance-mcp`) exposes 15 MCP JSON-RPC 2.0 tools over `stdin`/`stdout`, and `src/cli/glance-cli.ts` (`glance-cli`) provides a zero-dependency shell CLI for terminal-first coding agents (`Claude Code`, `Codex`, `Gemini CLI`, shell scripts).

---

## Unbranded Glance Search, Smart AI Routing, Wallpapers & Offline Dash

### 1. Glance Search & Smart Question Routing (`src/main/search.ts`, `src/shared/url.ts`, `src/renderer/search.*`)
- **Zero sticky engines:** `classifyOmnibarInput` separates URLs, natural-language questions (routed to the local AI drawer with a 1-click **"Search web instead →"** button), and keyword queries (routed to `search.html`).
- **Per-search one-shot chips:** Both the omnibar dropdown (`suggest.html`) and Glance Search (`search.html`) show one-shot buttons (`Glance`, `✦ AI`, `Google`, `Brave`, `DuckDuckGo`) that act only on the current query and never persist a default.
- **Zero-preload results delivery:** `runGlanceSearch` fetches organic results in the main process via `linkedom` (HTML → Lite → Wikipedia fallback), stripping ads and `uddg=` redirect trackers. Results and streamed `generateSearchAiAnswer` overviews are injected into `search.html` only when the tab's URL matches `searchFileUrl`, preserving `connect-src 'none'` CSP.

### 2. Brave-Style New Tab Backgrounds (`src/renderer/home.*`, `time-of-day.ts`, `atmosphere.ts`, `flapboard.ts`, `sound.ts`)
- **Auto · time of day (`time-of-day.ts`):** Pure sky keyframe interpolator smoothly blending across Night → Dawn → Morning → Midday → Golden Hour → Sunset → Dusk every 30s as the default backdrop.
- **Atmospheres (`atmosphere.ts`, `sound.ts`):** Four 2D canvas scenes (`Ocean`, `Desert`, `Forest`, `Rain`) with 900ms crossfades, ~30fps cap, `visibilitychange` pause, `prefers-reduced-motion` support, and 100% locally synthesized WebAudio ambience (off by default).
- **Ferry Departures Board (`flapboard.ts`, `flap-logic.ts`):** Opt-in split-flap wallpaper showing live time/date and ranked `topSites` from `library.ts` (never shown in Private tabs).

### 3. Offline Page & Glance Dash (`src/renderer/offline.*`, `runner-engine.ts`, `runner-ui.ts`, `game.*`)
- Connectivity failures (`-106`, `-105`, `-21`, `-109`) load local `offline.html`, auto-reloading on the `online` event and embedding **Glance Dash** (a pure, seeded endless runner tested in `test/runner-engine.test.ts` and also launchable anytime via `Cmd+Shift+G`).







