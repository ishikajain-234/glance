import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { AiProviderMode } from '../shared/types';
import type { SearchEngine } from '../shared/url';

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GlanceSettings {
  searchEngine: SearchEngine;
  smartAiSearch: boolean;
  aiProvider: AiProviderMode;
  aiEnabled: boolean;
  bookmarksBarOpen: boolean;
  shieldEnabled: boolean;
  lowDataMode: boolean;
  fingerprintShield: boolean;
  proxyRule: string;
  sleepMinutes: number;
  allowedSites: string[];
  cliAllowLocalhost: boolean;
  cliAllowedDomains: string[];
  cliRequireApproval: boolean;
  windowBounds?: WindowBounds;
  encryptedApiKey?: string;
}

const DEFAULT_SETTINGS: GlanceSettings = {
  searchEngine: 'google',
  smartAiSearch: true,
  aiProvider: 'local',
  aiEnabled: true,
  bookmarksBarOpen: false,
  shieldEnabled: true,
  lowDataMode: false,
  fingerprintShield: true,
  proxyRule: 'direct',
  sleepMinutes: 10,
  allowedSites: [],
  cliAllowLocalhost: false,
  cliAllowedDomains: [],
  cliRequireApproval: true,
};

export class SettingsStore {
  private readonly filePath: string;
  private data: GlanceSettings;
  private sessionApiKey = '';

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'glance-settings.json');
    this.data = this.loadFromDisk();
  }

  getAll(): Omit<GlanceSettings, 'encryptedApiKey'> & { hasApiKey: boolean } {
    return {
      searchEngine: this.data.searchEngine,
      smartAiSearch: this.data.smartAiSearch,
      aiProvider: this.data.aiProvider,
      aiEnabled: this.data.aiEnabled,
      bookmarksBarOpen: this.data.bookmarksBarOpen,
      shieldEnabled: this.data.shieldEnabled,
      lowDataMode: this.data.lowDataMode,
      fingerprintShield: this.data.fingerprintShield,
      proxyRule: this.data.proxyRule,
      sleepMinutes: this.data.sleepMinutes,
      allowedSites: [...this.data.allowedSites],
      cliAllowLocalhost: this.data.cliAllowLocalhost,
      cliAllowedDomains: [...this.data.cliAllowedDomains],
      cliRequireApproval: this.data.cliRequireApproval,
      windowBounds: this.data.windowBounds,
      hasApiKey: this.getApiKey().length > 0,
    };
  }

  update(
    patch: Partial<
      Pick<
        GlanceSettings,
        | 'searchEngine'
        | 'smartAiSearch'
        | 'aiProvider'
        | 'aiEnabled'
        | 'bookmarksBarOpen'
        | 'shieldEnabled'
        | 'lowDataMode'
        | 'fingerprintShield'
        | 'proxyRule'
        | 'sleepMinutes'
        | 'allowedSites'
        | 'cliAllowLocalhost'
        | 'cliAllowedDomains'
        | 'cliRequireApproval'
        | 'windowBounds'
      >
    >
  ): void {
    this.data = { ...this.data, ...patch };
    this.saveToDisk();
  }

  /**
   * Decrypts any stored API key asynchronously using Electron's non-deprecated async safeStorage API.
   */
  async init(): Promise<void> {
    if (!this.data.encryptedApiKey) return;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
      const buf = Buffer.from(this.data.encryptedApiKey, 'base64');
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
      this.sessionApiKey = result;
      if (shouldReEncrypt && result) {
        const reEncrypted = await safeStorage.encryptStringAsync(result);
        this.data.encryptedApiKey = reEncrypted.toString('base64');
        this.saveToDisk();
      }
    } catch {
      // Fall through to env fallback
    }
  }

  /**
   * Stores the AI API key encrypted in the OS Keychain via Electron's `safeStorage`,
   * or holds it only in memory if `persist` is false.
   */
  async setApiKey(apiKey: string, persist = true): Promise<void> {
    const clean = apiKey.trim();
    this.sessionApiKey = clean;

    if (!clean || !persist) {
      delete this.data.encryptedApiKey;
      this.saveToDisk();
      return;
    }

    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(clean);
      this.data.encryptedApiKey = encrypted.toString('base64');
      this.saveToDisk();
    }
  }

  getApiKey(): string {
    if (this.sessionApiKey) return this.sessionApiKey;
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  private loadFromDisk(): GlanceSettings {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<GlanceSettings>;
      return {
        searchEngine: parsed.searchEngine ?? DEFAULT_SETTINGS.searchEngine,
        smartAiSearch: parsed.smartAiSearch ?? DEFAULT_SETTINGS.smartAiSearch,
        aiProvider:
          parsed.aiProvider === 'local' ||
          parsed.aiProvider === 'ccr' ||
          parsed.aiProvider === 'auto' ||
          parsed.aiProvider === 'gemini'
            ? parsed.aiProvider
            : DEFAULT_SETTINGS.aiProvider,
        aiEnabled: parsed.aiEnabled ?? DEFAULT_SETTINGS.aiEnabled,
        bookmarksBarOpen: parsed.bookmarksBarOpen ?? DEFAULT_SETTINGS.bookmarksBarOpen,
        shieldEnabled: parsed.shieldEnabled ?? DEFAULT_SETTINGS.shieldEnabled,
        lowDataMode: parsed.lowDataMode ?? DEFAULT_SETTINGS.lowDataMode,
        fingerprintShield: parsed.fingerprintShield ?? DEFAULT_SETTINGS.fingerprintShield,
        proxyRule: typeof parsed.proxyRule === 'string' && parsed.proxyRule.trim() ? parsed.proxyRule : DEFAULT_SETTINGS.proxyRule,
        sleepMinutes: typeof parsed.sleepMinutes === 'number' ? parsed.sleepMinutes : DEFAULT_SETTINGS.sleepMinutes,
        allowedSites: Array.isArray(parsed.allowedSites) ? parsed.allowedSites : [],
        cliAllowLocalhost: Boolean(parsed.cliAllowLocalhost ?? DEFAULT_SETTINGS.cliAllowLocalhost),
        cliAllowedDomains: Array.isArray(parsed.cliAllowedDomains)
          ? parsed.cliAllowedDomains.filter((d): d is string => typeof d === 'string')
          : [],
        cliRequireApproval: parsed.cliRequireApproval ?? DEFAULT_SETTINGS.cliRequireApproval,
        windowBounds: parsed.windowBounds,
        encryptedApiKey: parsed.encryptedApiKey,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }
}
