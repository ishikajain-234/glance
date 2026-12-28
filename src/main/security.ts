import type { App, IpcMainInvokeEvent, Session, WebPreferences } from 'electron';
import { isSafeWebUrl } from '../shared/url';

/**
 * Strict Content Security Policy for Glance's own UI shell.
 * Blocks remote scripts, inline scripts, and outbound network requests from the UI chrome.
 */
const SHELL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: http: data:; connect-src 'none'; object-src 'none'; base-uri 'none'";

/**
 * Strips `Electron/<ver>` and `<appName>/<ver>` from the User-Agent string.
 * Google/YouTube Accounts reject logins when `Electron/` appears in the User-Agent.
 */
export function cleanUserAgent(rawUa: string, appName = 'glance'): string {
  const escapedName = appName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return rawUa
    .replace(/\sElectron\/[^\s]+/gi, '')
    .replace(new RegExp(`\\s${escapedName}\\/[^\\s]+`, 'gi'), '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Enables Chromium OS-level sandboxing across all renderer processes.
 * Must be called before `app.whenReady()`.
 */
export function enableGlobalSecurity(app: App): void {
  app.enableSandbox();
}

/**
 * Hardened `webPreferences` for Glance's own UI shell view.
 * Only this view receives the minimal `preload.ts` bridge.
 */
export function shellPreferences(preloadPath: string): WebPreferences {
  return {
    preload: preloadPath,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
  };
}

/**
 * Hardened `webPreferences` for untrusted remote web pages.
 * Optionally attaches our zero-privilege fingerprint guard preload (`sandbox: true`, no IPC/Node access).
 */
export function webTabPreferences(partition: string, fingerprintPreloadPath?: string): WebPreferences {
  return {
    partition,
    ...(fingerprintPreloadPath ? { preload: fingerprintPreloadPath } : {}),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
}

/**
 * Verifies an IPC message came strictly from our local UI shell file URL.
 */
export function isTrustedShellSender(
  senderUrl: string | undefined,
  expectedShellUrls: string | string[]
): boolean {
  if (!senderUrl) return false;
  const list = Array.isArray(expectedShellUrls) ? expectedShellUrls : [expectedShellUrls];
  try {
    const actual = new URL(senderUrl);
    if (actual.protocol !== 'file:') return false;
    return list.some((u) => {
      try {
        return actual.pathname === new URL(u).pathname;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export function assertTrustedIpc(
  event: IpcMainInvokeEvent,
  expectedShellUrls: string | string[]
): void {
  const frameUrl = event.senderFrame?.url;
  if (!isTrustedShellSender(frameUrl, expectedShellUrls)) {
    throw new Error(`Blocked untrusted IPC call from: ${frameUrl ?? 'unknown'}`);
  }
}

/**
 * Applies deny-by-default permissions to web tabs (only Glance shell receives mic),
 * clean User-Agent (for logins), and shell CSP.
 */
export function hardenSession(
  ses: Session,
  isShellSession: boolean,
  appName = 'glance',
  onPermissionBlocked?: (webContentsId: number, permission: string) => void
): void {
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    if (isShellSession && permission === 'media') {
      callback(true);
      return;
    }
    if (!isShellSession && wc) {
      onPermissionBlocked?.(wc.id, permission);
    }
    callback(false);
  });

  if (isShellSession) {
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [SHELL_CSP],
        },
      });
    });
    return;
  }

  ses.setUserAgent(cleanUserAgent(ses.getUserAgent(), appName));
}

/**
 * Enforces strict TLS certificate validation — never bypasses invalid certificates.
 */
export function installCertificateGuard(
  app: App,
  onCertError?: (webContentsId: number, url: string, error: string) => void
): void {
  app.on('certificate-error', (event, wc, url, error, _cert, callback) => {
    event.preventDefault();
    callback(false);
    if (wc && !wc.isDestroyed()) {
      onCertError?.(wc.id, url, error);
    }
  });
}

/**
 * Attaches global navigation and popup guards to every WebContents created by Electron.
 */
export function installWebContentsGuards(
  app: App,
  shellUrls: string | string[],
  getPartitionForWebContents: (webContentsId: number) => string,
  onNewTabUrl: (url: string, sourceWebContentsId: number) => void,
  onPopupBlocked?: (sourceWebContentsId: number, blockedUrl: string) => void,
  getFingerprintPreload?: () => string | undefined
): void {
  const popupBurst = new Map<number, number[]>();

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    const guardTargetUrl = (event: Electron.Event, targetUrl: string) => {
      const currentUrl = contents.getURL();
      const isShell = isTrustedShellSender(currentUrl, shellUrls);

      if (isShell) {
        if (!isTrustedShellSender(targetUrl, shellUrls)) {
          event.preventDefault();
        }
        return;
      }

      if (targetUrl !== 'about:blank' && !isSafeWebUrl(targetUrl)) {
        event.preventDefault();
        onPopupBlocked?.(contents.id, targetUrl);
      }
    };
    contents.on('will-navigate', guardTargetUrl);
    contents.on('will-redirect', guardTargetUrl);

    contents.setWindowOpenHandler(({ url, features }) => {
      const isAllowedTarget = url === 'about:blank' || isSafeWebUrl(url);
      if (!isAllowedTarget) {
        onPopupBlocked?.(contents.id, url);
        return { action: 'deny' };
      }

      // Rate-limit unsolicited popup floods (>2 popups within 2s from the same tab)
      const now = Date.now();
      const recent = (popupBurst.get(contents.id) ?? []).filter((t) => now - t < 2000);
      if (recent.length >= 2) {
        onPopupBlocked?.(contents.id, url);
        return { action: 'deny' };
      }
      recent.push(now);
      popupBurst.set(contents.id, recent);

      const wantsPopupWindow = /\b(width|height)=/i.test(features) || url === 'about:blank';
      if (wantsPopupWindow) {
        const partition = getPartitionForWebContents(contents.id);
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: webTabPreferences(partition, getFingerprintPreload?.()),
          },
        };
      }

      onNewTabUrl(url, contents.id);
      return { action: 'deny' };
    });
  });
}
