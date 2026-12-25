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
