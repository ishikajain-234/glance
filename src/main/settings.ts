import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import type { SearchEngine } from '../shared/url';

export interface GlanceSettings {
  searchEngine: SearchEngine;
  shieldEnabled: boolean;
  sleepMinutes: number;
  allowedSites: string[];
  encryptedApiKey?: string;
}

const DEFAULT_SETTINGS: GlanceSettings = {
  searchEngine: 'brave',
  shieldEnabled: true,
  sleepMinutes: 10,
  allowedSites: [],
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
      shieldEnabled: this.data.shieldEnabled,
      sleepMinutes: this.data.sleepMinutes,
      allowedSites: [...this.data.allowedSites],
      hasApiKey: this.getApiKey().length > 0,
    };
  }

  update(
    patch: Partial<Pick<GlanceSettings, 'searchEngine' | 'shieldEnabled' | 'sleepMinutes' | 'allowedSites'>>
  ): void {
    this.data = { ...this.data, ...patch };
    this.saveToDisk();
  }

  /**
   * Stores the AI API key encrypted in the OS Keychain via Electron's `safeStorage`,
   * or holds it only in memory if `persist` is false.
   */
  setApiKey(apiKey: string, persist = true): void {
    const clean = apiKey.trim();
    this.sessionApiKey = clean;

    if (!clean || !persist) {
      delete this.data.encryptedApiKey;
      this.saveToDisk();
      return;
    }

    if (safeStorage.isEncryptionAvailable()) {
      this.data.encryptedApiKey = safeStorage.encryptString(clean).toString('base64');
      this.saveToDisk();
    }
  }

  getApiKey(): string {
    if (this.sessionApiKey) return this.sessionApiKey;
    if (this.data.encryptedApiKey && safeStorage.isEncryptionAvailable()) {
      try {
        const buf = Buffer.from(this.data.encryptedApiKey, 'base64');
        this.sessionApiKey = safeStorage.decryptString(buf);
        return this.sessionApiKey;
      } catch {
        // Fall through to env fallback
      }
    }
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  private loadFromDisk(): GlanceSettings {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<GlanceSettings>;
      return {
        searchEngine: parsed.searchEngine ?? DEFAULT_SETTINGS.searchEngine,
        shieldEnabled: parsed.shieldEnabled ?? DEFAULT_SETTINGS.shieldEnabled,
        sleepMinutes: typeof parsed.sleepMinutes === 'number' ? parsed.sleepMinutes : DEFAULT_SETTINGS.sleepMinutes,
        allowedSites: Array.isArray(parsed.allowedSites) ? parsed.allowedSites : [],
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
