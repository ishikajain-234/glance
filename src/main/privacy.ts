import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ElectronBlocker, fromElectronDetails } from '@ghostery/adblocker-electron';
import fetch from 'cross-fetch';
import type { Session } from 'electron';

/**
 * Pure helper: parses a newline-delimited tracker domain list, ignoring comments and empty lines.
 */
export function parseTrackerList(rawText: string): Set<string> {
  const set = new Set<string>();
  for (const line of rawText.split(/\r?\n/)) {
    const clean = line.trim().toLowerCase();
    if (!clean || clean.startsWith('#')) continue;
    set.add(clean);
  }
  return set;
}

/**
 * Pure helper: checks whether `host` or any of its parent domains is in `trackers`.
 * Example: `pixel.ads.doubleclick.net` -> checks `pixel.ads.doubleclick.net`, `ads.doubleclick.net`, `doubleclick.net`.
 * Runs in O(number of domain labels).
 */
export function isTrackerDomain(host: string, trackers: Set<string>): boolean {
  const clean = host.toLowerCase().replace(/\.$/, '');
  if (!clean) return false;
  const parts = clean.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (trackers.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

/**
 * Extracts a coarse site key (last two labels, e.g. `youtube.com`) for third-party comparison.
 */
function siteBase(host: string): string {
  const parts = host.toLowerCase().split('.').filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join('.') : host.toLowerCase();
}

/**
 * Pure helper: returns true when `requestUrl` goes to a different site than `pageUrl`.
 */
export function isThirdPartyRequest(requestUrl: string, pageUrl: string | undefined): boolean {
  if (!pageUrl) return true;
  try {
    const reqHost = new URL(requestUrl).hostname;
    const pageHost = new URL(pageUrl).hostname;
    if (!reqHost || !pageHost) return true;
    return siteBase(reqHost) !== siteBase(pageHost);
  } catch {
    return true;
  }
}

export class PrivacyShield {
  private readonly trackers: Set<string>;
  private readonly attachedSessions = new WeakSet<Session>();
  private readonly allowedSites = new Set<string>();
  private blocker: ElectronBlocker | null = null;
  private enabled = true;
  private lowDataMode = false;
  private totalBlocked = 0;

  constructor(
    trackerFilePath: string,
    private readonly onBlocked: (webContentsId: number, blockedHost: string) => void,
    initialAllowedSites: string[] = []
  ) {
    const raw = fs.readFileSync(trackerFilePath, 'utf8');
    this.trackers = parseTrackerList(raw);
    for (const s of initialAllowedSites) {
      if (s.trim()) this.allowedSites.add(s.trim().toLowerCase());
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
  }

  isLowDataMode(): boolean {
    return this.lowDataMode;
  }

  setLowDataMode(value: boolean): void {
    this.lowDataMode = value;
  }

  getAllowedSites(): string[] {
    return Array.from(this.allowedSites);
  }

  isSiteAllowed(pageUrl: string | undefined): boolean {
    if (!pageUrl) return false;
    try {
      const host = new URL(pageUrl).hostname.toLowerCase();
      return this.allowedSites.has(host);
    } catch {
      return false;
    }
  }

  toggleSiteAllowed(pageUrl: string | undefined): boolean {
    if (!pageUrl) return false;
    try {
      const host = new URL(pageUrl).hostname.toLowerCase();
      if (!host) return false;
      if (this.allowedSites.has(host)) {
        this.allowedSites.delete(host);
        return false;
      }
      this.allowedSites.add(host);
      return true;
    } catch {
      return false;
    }
  }

  getTotalBlocked(): number {
    return this.totalBlocked;
  }

  getRuleCount(): number {
    return this.trackers.size + (this.blocker ? 50000 : 0);
  }

  /**
   * Loads full EasyList + EasyPrivacy rulesets asynchronously via `@ghostery/adblocker-electron`
   * with disk caching so browser startup never blocks.
   */
  async initFullAdblocker(cacheDir: string): Promise<void> {
    try {
      const cachePath = path.join(cacheDir, 'glance-adblocker.bin');
      this.blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
        path: cachePath,
        read: fsp.readFile,
        write: fsp.writeFile,
      });
    } catch {
      // Keep local trackers.txt fallback active if offline on first run
    }
  }

  attachToSession(ses: Session, getPageUrlByWcId: (wcId: number) => string | undefined): void {
    if (this.attachedSessions.has(ses)) return;
    this.attachedSessions.add(ses);

    ses.webRequest.onBeforeRequest((details, callback) => {
      if (!this.enabled || details.resourceType === 'mainFrame') {
        callback({});
        return;
      }

      let reqHost = '';
      try {
        reqHost = new URL(details.url).hostname;
      } catch {
        callback({});
        return;
      }

      const wcId = details.webContentsId ?? -1;
      const pageUrl = wcId > 0 ? getPageUrlByWcId(wcId) : details.referrer;

      // Respect per-site shield override
      if (this.isSiteAllowed(pageUrl)) {
        callback({});
        return;
      }

      if (isThirdPartyRequest(details.url, pageUrl) && isTrackerDomain(reqHost, this.trackers)) {
        this.totalBlocked += 1;
        if (wcId > 0) this.onBlocked(wcId, reqHost.toLowerCase());
        callback({ cancel: true });
        return;
      }

      if (this.blocker) {
        try {
          const matchRes = this.blocker.match(
            fromElectronDetails({
              ...details,
              referrer: pageUrl || details.referrer,
            })
          );
          if (matchRes.match) {
            this.totalBlocked += 1;
            if (wcId > 0) this.onBlocked(wcId, reqHost.toLowerCase());
            callback({ cancel: true });
            return;
          }
        } catch {
          // ignore malformed filter match
        }
      }

      if (
        this.lowDataMode &&
        isThirdPartyRequest(details.url, pageUrl) &&
        (details.resourceType === 'media' || details.resourceType === 'font')
      ) {
        this.totalBlocked += 1;
        if (wcId > 0) this.onBlocked(wcId, `${reqHost.toLowerCase()} (data-saver)`);
        callback({ cancel: true });
        return;
      }

      if (/\/(?:pagead|adservice|pixel\.gif|telemetry|beacon\.js)/i.test(details.url) && isThirdPartyRequest(details.url, pageUrl)) {
        this.totalBlocked += 1;
        if (wcId > 0) this.onBlocked(wcId, reqHost.toLowerCase());
        callback({ cancel: true });
        return;
      }

      callback({});
    });
  }
}
