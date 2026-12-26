# Architectural Decisions & Trade-offs

| # | Decision | Alternatives Considered | Why We Chose This |
|---|---|---|---|
| 1 | **Electron v1 (TypeScript + Chromium)** | Native Chromium C++ fork; Tauri | Real Chromium rendering & security primitives in ~3,500 lines we understand completely. A C++ fork (~35M LOC) makes rapid iteration and solo security patching impractical. Tauri uses WebKit on macOS, not Chromium. |
| 2 | **`BaseWindow` + `WebContentsView`** | Deprecated `BrowserView`; `<iframe>`; `<webview>` | Current Electron API for multi-view composition; supports `setBorderRadius` and true process isolation per tab. Sites block `<iframe>`, and `<webview>` is legacy. |
| 3 | **Zero frameworks / no bundler (`tsc` only)** | React + Vite + Electron Forge | Zero magic glue; every DOM update, IPC call, and compiled JS file is directly readable and explainable line by line. |
| 4 | **Hardened split: Shell vs Web Tabs** | `nodeIntegration: true` | Web tabs run with `sandbox: true`, `nodeIntegration: false`, and **no preload**, while `assertTrustedIpc` locks IPC strictly to our local `index.html` URL. |
| 5 | **Third-party hostname blocker (`onBeforeRequest`)** | Full EasyList engine library | Clean, auditable `O(labels)` domain-label lookup that never blocks first-party assets or main-frame navigation. Upgrade path: EasyList cosmetic rules. |
| 6 | **Clean User-Agent + sandboxed OAuth popups** | Default Electron UA; blocking all popups | Google/YouTube reject UAs advertising `Electron/`, and OAuth requires `window.opener`. Sized popups open with `webTabPreferences(partition)` (no Node, no preload). |
| 7 | **Process-destroying tab sleep (`wc.close()`)** | JS timer throttling only | Throttling saves CPU, not renderer RAM. Destroying idle views frees real OS memory measured via `app.getAppMetrics()`. |
| 8 | **Text snapshots (`data-glance-ref`) + diffs** | Raw HTML; vision screenshots every step | Cuts context size dramatically and makes targeting deterministic. Diffs after Step 1 reduce repeated tokens. |
| 9 | **Trusted `sendInputEvent` / `insertText`** | `element.click()` in page JS | React/modern SPAs ignore synthetic `.click()` or `.value =` mutations; Chromium input events behave like real user interaction. |
| 10 | **Zero-key Ollama default + optional Gemini failover** | Mandatory cloud API key | Runs AI Chat, Multi-Tab Research, and Agent tool calls locally on `127.0.0.1:11434` (Ollama) with zero API key or cloud cost; optional Gemini API key uses task routing + `429`/`503` failover. |
| 11 | **Local VAD + 16kHz WAV + zero-token voice routing** | Continuous raw audio streaming | Silence sends 0 bytes / 0 tokens; deterministic commands (`open gmail`, `go back`) execute locally with 0 LLM tokens. |
| 12 | **Isolated `AgentRun` map + risky-action gate** | Single global agent; fully autonomous clicks | Enables concurrent parallel agents without cookie access (`agent-<id>`), while requiring human confirmation on payments/deletions/passwords. |
| 13 | **Localhost MCP bridge with bearer token** | Open debug port (`--remote-debugging-port`) | Exposes only high-level safe tools (`open`, `snapshot`, `click`, `type`) on `127.0.0.1` with a `0600` per-session token — never unrestricted CDP access. |

## Known Limitations (Honest Scope)
- Page reader does not pierce closed Shadow DOM or cross-origin `<iframe>`s yet.
- Canvas/WebGL-only web apps have no DOM elements to ref-tag.
- Extension ecosystem (`chrome.*`) and auto-updater packaging (`.dmg` code signing) are post-v1 items.
- Transitioning core C++ patches to a native Chromium fork remains the long-term roadmap after validating product workflows in v1.
