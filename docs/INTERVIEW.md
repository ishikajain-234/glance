# Glance — Interview Practice Q&A

1. **Why Electron instead of forking Chromium C++ right away?**
   A Chromium fork is ~35M lines of C++ and takes hours to compile, and keeping up with weekly Chromium security patches as a solo developer is unsustainable. Electron gives us the real Chromium engine so we could build and test privacy isolation, resource management, local AI/RAG/agent safety, and unbranded search across ~17,000 lines of strict TypeScript (with 57 automated tests), with a clear path to Chromium Views later.
2. **How do you stop a malicious webpage from exploiting Electron's Node.js access?**
   Global `app.enableSandbox()`, `sandbox: true`, `nodeIntegration: false`, `contextIsolation: true`, **zero preload** on web tabs, strict CSP (`connect-src 'none'`) on the shell UI, and `assertTrustedIpc` checking `event.senderFrame?.url` on every IPC handler.
3. **Why `BaseWindow` + `WebContentsView` instead of `<iframe>` or `<webview>`?**
   Sites send `X-Frame-Options` / CSP `frame-ancestors` that break `<iframe>`, and `<webview>` is deprecated/limited. `WebContentsView` gives each tab an isolated Chromium `WebContents` with native `setBorderRadius` and clean z-order layout.
4. **Why did Google/YouTube login fail initially and how did you fix it?**
   Electron's default User-Agent includes `Electron/<ver>`, which Google Accounts blocks, and OAuth popups need `window.opener`. `cleanUserAgent` strips `Electron/` and the app token, while `setWindowOpenHandler` allows sized auth popups strictly inside sandboxed child windows with no Node/preload.
5. **How do Private Tabs and Agent isolation work without clearing cookies manually?**
   Electron partitions without a `persist:` prefix (`private-<id>`, `agent-<id>`) live purely in RAM. When the tab closes, cookies, storage, and cache disappear automatically, and agents never see the user's `persist:main` logins.
6. **How does the Privacy Shield avoid breaking websites?**
   It only checks subresources (`resourceType !== 'mainFrame'`), compares base domains so first-party requests pass (`isThirdPartyRequest`), walks parent labels in `O(labels)` against `Set<string>`, and supports per-site overrides.
7. **Why does closing a sleeping tab's `WebContents` save more memory than throttling?**
   Throttling only pauses timers/JS CPU; closing `webContents` terminates the entire Chromium renderer process. We capture its actual `workingSetSize` via `app.getAppMetrics()` right before closing so "MB freed" is measured, not guessed.
8. **Why text snapshots with `data-glance-ref` instead of screenshots?**
   Snapshots use a fraction of the tokens of images, work with any text/tool-calling model, and target elements deterministically by `[ref]` rather than brittle CSS selectors or pixel guessing.
9. **How do you handle stale element refs when a SPA re-renders?**
   If `data-glance-ref="N"` disappears, `locateRef` returns `found: false` instead of clicking the wrong button, and the next step captures a fresh snapshot.
10. **Why `sendInputEvent` / `insertText` instead of `el.click()`?**
    Modern frameworks (React/Angular) rely on trusted browser input events and focus/selection state; `webContents.sendInputEvent` dispatches real Chromium pointer/key events.
11. **How do you defend against prompt injection in the browser?**
    Defense in depth: `scanForInjection` inspects visible + hidden DOM text, `<page>` is explicitly marked untrusted in the system prompt, `agent-<id>` has no user cookies, and `isRiskyAction` requires human **Allow / Deny** on payments, deletions, submits, and password fields.
12. **How do you protect user privacy when calling external AI APIs?**
    `redactPii` masks emails, phones, and Luhn-checked cards before sending; Consent Preview shows the payload/token estimate; `store: false` disables server retention; and API keys are stored via `safeStorage` (macOS Keychain).
13. **How does your model orchestrator work and why does it fail over?**
    Lightweight tasks (`ask`, `summarize`) route to `gemini-3.5-flash-lite`, audio to `gemini-transcribe-1`, tool-calling agents to `gemini-4-hydrogen`, and multi-tab synthesis to `gemini-4-neon`. On `429`/`503` demand spikes or missing model IDs, `runGeminiTurn` automatically fails over down the chain and falls back to `/v1beta/models/:generateContent`.
14. **How do Live Captions and the Voice Agent minimize tokens?**
    Client-side RMS VAD skips silent audio chunks (`0` tokens), downsampling compresses 48kHz audio to 16kHz mono WAV (`6×` smaller), `routeVoiceTranscript` handles deterministic commands (`open gmail`, `go back`) with `0` LLM tokens, and spoken replies use free local `window.speechSynthesis`.
15. **How does tab-audio capture work on macOS without recording the whole screen?**
    `setDisplayMediaRequestHandler` (restricted strictly to our local `shellUrl`) binds `getDisplayMedia` directly to `activeTab.webContents.mainFrame` with `enableLocalEcho: true`, and stops video tracks immediately.
16. **How can external CLI agents like Claude Code use Glance safely?**
    Glance exposes an authenticated `127.0.0.1` HTTP bridge (`~/.glance/bridge.json`, mode `0600`, random bearer token) and a zero-dependency stdio MCP server (`src/mcp/server.ts`) driving isolated `🤖` tabs — avoiding the huge risk of exposing raw `--remote-debugging-port`.
17. **What happens if two AI agents run at once?**
    `AgentController` stores independent `InternalRun` states in a `Map`, each bound to its own `tabId` and `agent-<id>` partition, so parallel runs never share cookies, snapshots, or approval gates.
18. **What are the honest limitations of Glance v1?**
    Closed Shadow DOM / cross-origin iframes aren't walked by `collectPageInDom`, canvas-heavy apps lack DOM refs, Glance Search fetches public upstream endpoints rather than running a proprietary web crawler, and it has no Chrome extension store or code-signed `.dmg` yet.
19. **How does Glance Search work without giving web tabs IPC access or leaking third-party tracking?**
    `src/main/search.ts` fetches organic results in the main process (stripping ads and unwrapping redirect trackers like `uddg=` via `linkedom`, with fallback across HTML → Lite → Wikipedia), while `search.html` stays zero-preload with `connect-src 'none'` CSP. Results and streamed local AI overviews are pushed in only when the tab URL matches our exact `searchFileUrl`, and one-shot engine buttons (`Google`, `Brave`, `DDG`) never persist a sticky default.
20. **How does Smart Question Routing avoid misfiring on normal URLs or keyword searches?**
    `classifyOmnibarInput` in `src/shared/url.ts` checks explicit `http(s)`, `localhost`, unsafe schemes, and bare domains first so URLs always navigate cleanly. Only natural-language questions (trailing `?` with ≥2 words, question/task lead-ins with ≥3 words, or explicit `@ai`/`/ai`/`?` prefixes) route to the local AI drawer—and every routed bubble includes a 1-click **"Search web instead →"** button.
21. **Why synthesize Atmosphere sounds and run wallpapers/games locally instead of fetching media?**
    Zero external network requests keep New Tab (`home.html`), offline (`offline.html`), and game (`game.html`) pages fast, 100% functional offline, and compliant with strict `default-src 'self'` CSP—and animations pause automatically on `visibilitychange` and respect `prefers-reduced-motion`.
