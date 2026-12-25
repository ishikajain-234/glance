import type { App, IpcMainInvokeEvent, Session, WebFrameMain, WebPreferences } from 'electron';
import { isSafeWebUrl } from '../shared/url';

/**
 * Strict Content Security Policy for Glance's own UI shell.
 * Blocks remote scripts, inline scripts, and outbound network requests from the UI chrome.
 */
const SHELL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'";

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
 * Notice: NO preload script and NO Node access; each tab lives in an explicit session partition.
 */
export function webTabPreferences(partition: string): WebPreferences {
  return {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
}

/**
 * Verifies an IPC message came strictly from our local UI shell file URL.
 * Prevents compromised pages or subframes from calling privileged main-process handlers.
 */
export function isTrustedShellSender(senderUrl: string | undefined, expectedShellUrl: string): boolean {
  if (!senderUrl) return false;
  try {
    const actual = new URL(senderUrl);
    const expected = new URL(expectedShellUrl);
    return actual.protocol === 'file:' && actual.pathname === expected.pathname;
  } catch {
    return false;
  }
}

export function assertTrustedIpc(event: IpcMainInvokeEvent, expectedShellUrl: string): void {
  const frameUrl = event.senderFrame?.url;
  if (!isTrustedShellSender(frameUrl, expectedShellUrl)) {
    throw new Error(`Blocked untrusted IPC call from: ${frameUrl ?? 'unknown'}`);
  }
}

/**
 * Applies deny-by-default permissions, clean User-Agent (for logins), and shell CSP.
 * Only our trusted local shell URL is allowed mic (`media`) and tab-audio (`display-capture`) access.
 */
export function hardenSession(
  ses: Session,
  isShellSession: boolean,
  appName = 'glance',
  shellUrl?: string,
  getActiveTabFrame?: () => WebFrameMain | null
): void {
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    if (
      isShellSession &&
      shellUrl &&
      isTrustedShellSender(wc.getURL(), shellUrl) &&
      (permission === 'media' || permission === 'display-capture')
    ) {
      callback(true);
      return;
    }
    callback(false);
  });

  if (isShellSession) {
    if (shellUrl && getActiveTabFrame) {
      ses.setDisplayMediaRequestHandler((request, callback) => {
        if (!isTrustedShellSender(request.frame?.url, shellUrl)) {
          callback(null);
          return;
        }
        const frame = getActiveTabFrame();
        if (!frame) {
          callback(null);
          return;
        }
        callback({ video: frame, audio: frame, enableLocalEcho: true });
      });
    }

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

  // Present standard Chromium UA to websites so Google/YouTube/OAuth logins are not blocked.
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent(), appName));
}

/**
 * Attaches global navigation and popup guards to every WebContents created by Electron.
 */
export function installWebContentsGuards(
  app: App,
  shellUrl: string,
  getPartitionForWebContents: (webContentsId: number) => string,
  onNewTabUrl: (url: string, sourceWebContentsId: number) => void
): void {
  app.on('web-contents-created', (_event, contents) => {
    // Disallow legacy <webview> embedding
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });

    // Restrict where tabs (and the UI shell) are allowed to navigate
    contents.on('will-navigate', (event, targetUrl) => {
      const currentUrl = contents.getURL();
      const isShell = isTrustedShellSender(currentUrl, shellUrl);

      if (isShell) {
        if (!isTrustedShellSender(targetUrl, shellUrl)) {
          event.preventDefault();
        }
        return;
      }

      if (targetUrl !== 'about:blank' && !isSafeWebUrl(targetUrl)) {
        event.preventDefault();
      }
    });

    // Route regular links to a new tab, but allow sized OAuth/login popups in a sandboxed child window
    // so `window.opener` works for "Sign in with Google" and similar auth flows.
    contents.setWindowOpenHandler(({ url, features }) => {
      const isAllowedTarget = url === 'about:blank' || isSafeWebUrl(url);
      if (!isAllowedTarget) return { action: 'deny' };

      const wantsPopupWindow = /\b(width|height)=/i.test(features) || url === 'about:blank';
      if (wantsPopupWindow) {
        const partition = getPartitionForWebContents(contents.id);
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: webTabPreferences(partition),
          },
        };
      }

      onNewTabUrl(url, contents.id);
      return { action: 'deny' };
    });
  });
}
