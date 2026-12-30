# Glance Threat Model & Security Controls

## 1. Malicious Websites (XSS / RCE Attempt)
- **Risk:** A compromised webpage attempts to read local files, execute shell commands, or invoke Glance's internal IPC channels.
- **Controls:**
  - `app.enableSandbox()` forces Chromium OS sandboxing across all renderers.
  - Web tabs run with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, and **no privileged IPC preload** (only the optional zero-privilege fingerprint guard preload).
  - Local internal tab pages (`home.html`, `search.html`, `offline.html`, `game.html`) also run with **zero IPC preload** and strict `connect-src 'none'` CSP; they communicate with the main process strictly through bounded URL hash actions (`#focus-`, `#q=`, `#ai-`, `#ext=`), and `TabManager` verifies the exact `file://` URL before injecting search data.
  - `assertTrustedIpc` verifies `event.senderFrame?.url` matches our exact local `index.html` / `suggest.html` file URLs before any IPC handler executes.
  - `will-navigate` and `will-redirect` restrict tabs to `http:` / `https:` / `about:blank` (blocking `file://`, `javascript:`, `data:` execution).
  - Shell UI enforces strict CSP (`default-src 'self'; script-src 'self'; connect-src 'none'`).

## 2. Website Permission Abuse, Certificates & Tracking
- **Risk:** Sites silently access camera/mic/location, spam pop-up windows, serve broken TLS certificates, serve risky executables, leak local LAN IP via WebRTC, or track users across sites.
- **Controls:**
  - Web sessions use deny-by-default `setPermissionRequestHandler` (microphone is granted **only** to `index.html`, never websites) and record blocked permission attempts per tab.
  - `installCertificateGuard` enforces strict TLS validation (`certificate-error` -> `callback(false)`, never bypasses invalid certs) and Omnibar indicates `HTTPS` vs insecure `HTTP`.
  - `installWebContentsGuards` blocks unsafe schemes and rate-limits unsolicited pop-up bursts (`>2` in 2s per tab), tracking blocked pop-up counts per tab.
  - Downloads check executable extensions (`.dmg`, `.pkg`, `.app`, `.sh`, `.exe`, `.bat`) cleanly before user opening.
  - Every tab applies `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`.
  - `PrivacyShield` blocks known third-party trackers at the network layer (`webRequest.onBeforeRequest`) and logs blocked domains per tab, with 1-click **Clear Site Data**.
  - **Fingerprint Shield** ([fingerprint.ts](src/main/fingerprint.ts), [fingerprint-preload.ts](src/preload/fingerprint-preload.ts)): injects zero-privilege `sandbox: true` defense at `document_start` to normalize `hardwareConcurrency`/`deviceMemory`, mask WebGL vendor/renderer strings (`0x9245`/`0x9246`), and add deterministic Canvas 2D readback jitter.
  - **Named Cookie Containers (`Work`, `Shopping`, `Research`)** isolate cookies and storage across Chromium partitions (`persist:container-*`).
  - **Proxy / Tor SOCKS5 Switching** ([proxy.ts](src/main/proxy.ts)): enforces validated proxy rules (`socks5://127.0.0.1:9050`, HTTP/HTTPS) per Chromium session while keeping `localhost`/`127.0.0.1` AI & MCP direct.
  - Private tabs use memory-only partitions (`private-<id>` without `persist:`).

## 3. Prompt Injection & Runaway AI Agents
- **Risk:** Hidden webpage text instructs the AI agent to click "Buy", "Delete", or exfiltrate user sessions/API keys.
- **Controls:**
  - Agent tabs run in isolated `agent-<id>` partitions (no access to user's `persist:main` cookies or logins; history is never recorded).
  - `scanForInjection` inspects both visible text and hidden DOM nodes (`display:none`, `opacity:0`, tiny font).
  - Prompts wrap page and search data in `<page>…</page>` / `<search_results>…</search_results>` marked explicitly as untrusted data.
  - `isRiskyAction` pauses execution for explicit human **Allow / Deny** on purchase, delete, submit, send, and password inputs.
  - `ask_human` pauses for logins/2FA/CAPTCHAs; loop caps at 15 steps; Pause/Stop buttons work anytime.

## 4. Data & Credential Leakage
- **Risk:** Personal data on pages leaks to LLM logs, or API keys are stolen from plain-text config files.
- **Controls:**
  - `redactPii` masks emails, phone numbers, and Luhn-valid card numbers before data leaves the browser.
  - Interactions API requests set `store: false`.
  - Gemini API keys are encrypted in macOS Keychain via Electron `safeStorage` (or kept RAM-only).
  - Localhost MCP/CLI bridge ([mcp-bridge.ts](src/main/mcp-bridge.ts), [cli-security.ts](src/main/cli-security.ts)) enforces **7 defense-in-depth layers**:
    1. **Transport & Auth:** Strictly `127.0.0.1`, `Host` DNS-rebinding guard, cross-origin `Origin`/`Referer` browser rejection, constant-time SHA-256 `timingSafeEqual` bearer token verification, strict `application/json` content-type, 256 KB / 10s body limits, and 1-click **Rotate Key**.
    2. **SSRF & Redirect Firewall:** Unconditionally blocks cloud metadata (`169.254.169.254`, `metadata.google.internal`), Glance's own bridge port, Ollama (`11434`), private LAN IPs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `.local`, `.internal`), obfuscated numeric IPs, and embedded credentials (`user:pass@host`) — enforced on both CLI calls **and** Chromium `will-navigate`/`will-redirect` inside agent tabs. Localhost testing is opt-in, and an optional **Domain Allowlist** restricts navigation to approved domains.
    3. **Secret & PII Scrubbing:** Outbound snapshots, extractions, console logs, and SEO reports strip PII (`redactPii`) plus API keys/JWTs/PEM private keys/URL token params (`scrubSecrets`); inbound `type` calls flag secret-typing attempts.
    4. **CLI Human-in-the-Loop Gate:** Risky clicks/typing (`buy`, `delete`, `submit`, `authorize`, password fields), secret typing, or any mutating action on a page with detected prompt injection pause for explicit **Allow Once / Deny** approval in Glance's UI (auto-denies after 60s).
    5. **Quotas & Concurrency:** Sliding-window rate limiter (`45 calls/min` → `429`), max concurrent agent tab cap (`5`), and per-tab command mutex serialization.
    6. **Untrusted Output Sandboxing:** Webpage output is wrapped in explicit `<<<UNTRUSTED_WEBPAGE_CONTENT>>>` delimiters with injection warnings.
    7. **Persistent Audit Log:** Every call, block, approval, and denial is logged to `~/.glance/cli-audit.jsonl` (`0600`, inspectable via `glance-cli audit`).
