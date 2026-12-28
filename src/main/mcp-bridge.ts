import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { CliBridgeStatus, CliEvent } from '../shared/types';
import {
  clickRef,
  goBack,
  openSafeUrl,
  pressKey,
  scrollPage,
  selectOptionRef,
  typeIntoRef,
  waitForPage,
} from './page-actions';
import {
  extractArticleWithReadability,
  extractReadableContent,
  formatSnapshot,
  readPageSnapshot,
  scanForInjection,
} from './page-reader';
import { redactPii } from './redact';
import { analyzePageSeo, formatSeoMarkdown } from './seo';

export interface BridgeTarget {
  ensureAgentTab: (url?: string) => { tabId: string; wc: WebContents };
  getAgentTab: (tabId?: string) => { tabId: string; wc: WebContents } | null;
  closeAgentTab: (tabId: string) => boolean;
  getConsoleLogs: (tabId: string) => string[];
  listTabsSummary: () => Array<{ id: string; title: string; url: string; mode: string; active: boolean }>;
  onStateChanged?: () => void;
}

/**
 * Pure request validator for the localhost CLI/MCP bridge.
 */
export function isAuthorizedBridgeRequest(
  authHeader: string | undefined,
  expectedToken: string
): boolean {
  if (!authHeader || !expectedToken) return false;
  return authHeader === `Bearer ${expectedToken}`;
}

/**
 * Pure Host header check preventing DNS rebinding against the localhost bridge.
 */
export function isAllowedLocalHost(hostHeader: string | undefined, port: number | null): boolean {
  if (!hostHeader || port === null) return false;
  return hostHeader === `127.0.0.1:${port}` || hostHeader === `localhost:${port}`;
}

export class McpBridgeServer {
  private server: http.Server | null = null;
  private port: number | null = null;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private readonly infoPath = path.join(os.homedir(), '.glance', 'bridge.json');
  private paused = false;
  private totalCalls = 0;
  private lastAgentTabId: string | null = null;
  private readonly recentEvents: CliEvent[] = [];

  constructor(private readonly target: BridgeTarget) {}

  getPort(): number | null {
    return this.port;
  }

  getStatus(): CliBridgeStatus {
    return {
      port: this.port,
      paused: this.paused,
      totalCalls: this.totalCalls,
      activeTabId: this.lastAgentTabId,
      recentEvents: [...this.recentEvents],
    };
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.target.onStateChanged?.();
  }

  async start(): Promise<number> {
    if (this.server && this.port !== null) return this.port;

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : null;

    if (this.port !== null) {
      fs.mkdirSync(path.dirname(this.infoPath), { recursive: true });
      fs.writeFileSync(
        this.infoPath,
        JSON.stringify({ port: this.port, token: this.token, pid: process.pid }, null, 2),
        { encoding: 'utf8', mode: 0o600 }
      );
    }

    return this.port ?? 0;
  }

  stop(): void {
    try {
      if (fs.existsSync(this.infoPath)) fs.unlinkSync(this.infoPath);
    } catch {
      // ignore cleanup error
    }
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  private recordEvent(tool: string, tabId: string, summary: string, status: 'done' | 'error'): void {
    this.totalCalls += 1;
    this.recentEvents.unshift({ time: Date.now(), tool, tabId, summary, status });
    if (this.recentEvents.length > 20) this.recentEvents.pop();
    this.target.onStateChanged?.();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (!isAllowedLocalHost(req.headers.host, this.port)) {
      send(403, { error: 'Forbidden host' });
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      send(200, { ok: true, paused: this.paused });
      return;
    }

    if (req.method !== 'POST' || req.url !== '/command') {
      send(404, { error: 'Not found' });
      return;
    }

    if (!isAuthorizedBridgeRequest(req.headers.authorization, this.token)) {
      send(401, { error: 'Unauthorized' });
      return;
    }

    if (this.paused) {
      send(423, { ok: false, error: 'CLI bridge is paused by user in Glance UI.' });
      return;
    }

    let cmdName = '';
    let tabIdForLog = '-';
    try {
      const rawBody = await readBody(req);
      const parsed = JSON.parse(rawBody || '{}') as { name?: string; args?: Record<string, unknown> };
      cmdName = parsed.name ?? '';
      const result = await this.executeCommand(cmdName, parsed.args ?? {});
      tabIdForLog = result.tabId ?? '-';
      this.recordEvent(cmdName || 'unknown', tabIdForLog, result.summary, 'done');
      send(200, {
        ok: true,
        tabId: result.tabId,
        text: result.text,
        ...(result.imageBase64 ? { imageBase64: result.imageBase64, mimeType: 'image/png' } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordEvent(cmdName || 'error', tabIdForLog, message.slice(0, 80), 'error');
      send(400, { ok: false, error: message });
    }
  }

  private resolveTargetTab(tabIdArg: unknown): { tabId: string; wc: WebContents } {
    if (typeof tabIdArg === 'string' && tabIdArg.trim()) {
      const specific = this.target.getAgentTab(tabIdArg.trim());
      if (!specific) {
        throw new Error(
          `Agent tab "${tabIdArg}" not found (CLI agents can only access isolated agent tabs).`
        );
      }
      return specific;
    }
    return this.target.getAgentTab() ?? this.target.ensureAgentTab();
  }

  private async executeCommand(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ tabId: string | null; text: string; summary: string; imageBase64?: string }> {
    if (name === 'list_tabs' || name === 'tabs') {
      const tabs = this.target.listTabsSummary().map((t) =>
        t.mode === 'agent'
          ? t
          : { id: t.id, title: '[Protected user tab]', url: '(isolated)', mode: t.mode, active: t.active }
      );
      return {
        tabId: null,
        text: JSON.stringify(tabs, null, 2),
        summary: `Listed ${tabs.length} tabs`,
      };
    }

    if (name === 'close_tab') {
      const id = typeof args.tabId === 'string' ? args.tabId.trim() : '';
      if (!id) throw new Error('Expected tabId to close');
      const closed = this.target.closeAgentTab(id);
      if (!closed) throw new Error(`Cannot close "${id}": only isolated agent tabs can be closed via CLI.`);
      if (this.lastAgentTabId === id) this.lastAgentTabId = null;
      return { tabId: id, text: `Closed agent tab ${id}`, summary: `Closed ${id}` };
    }

    let target: { tabId: string; wc: WebContents };
    let actionNote = '';

    if (name === 'new_tab') {
      const startUrl = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined;
      target = this.target.ensureAgentTab(startUrl);
      if (startUrl) {
        for (let i = 0; i < 20 && target.wc.isLoading(); i++) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      actionNote = `Opened isolated agent tab ${target.tabId}${startUrl ? ` at ${startUrl}` : ''}`;
    } else {
      target = this.resolveTargetTab(args.tabId);
    }

    this.lastAgentTabId = target.tabId;
    const wc = target.wc;

    if (name === 'open') {
      actionNote = await openSafeUrl(wc, String(args.url ?? ''));
    } else if (name === 'click') {
      actionNote = await clickRef(wc, Number(args.ref));
    } else if (name === 'type') {
      actionNote = await typeIntoRef(wc, Number(args.ref), String(args.text ?? ''), Boolean(args.submit));
    } else if (name === 'select') {
      actionNote = await selectOptionRef(wc, Number(args.ref), String(args.value ?? ''));
    } else if (name === 'press_key') {
      actionNote = await pressKey(wc, String(args.key ?? 'Enter'));
    } else if (name === 'wait') {
      actionNote = await waitForPage(wc, {
        ms: args.ms !== undefined ? Number(args.ms) : undefined,
        text: typeof args.text === 'string' ? args.text : undefined,
      });
    } else if (name === 'scroll') {
      const d = args.direction;
      const dir = d === 'up' || d === 'down' || d === 'top' || d === 'bottom' ? d : 'down';
      actionNote = await scrollPage(wc, dir);
    } else if (name === 'back') {
      actionNote = await goBack(wc);
    } else if (name === 'console') {
      const logs = this.target.getConsoleLogs(target.tabId);
      return {
        tabId: target.tabId,
        text: logs.length > 0 ? logs.join('\n') : '(no console messages recorded in this tab)',
        summary: `Read ${logs.length} console logs`,
      };
    } else if (name === 'seo') {
      const report = await analyzePageSeo(wc);
      return {
        tabId: target.tabId,
        text: formatSeoMarkdown(report),
        summary: `SEO score ${report.score}/100`,
      };
    } else if (name === 'screenshot') {
      const image = await wc.capturePage();
      const pngBase64 = image.toPNG().toString('base64');
      return {
        tabId: target.tabId,
        text: `Captured PNG screenshot of ${target.tabId} (${wc.getURL()})`,
        summary: 'Captured screenshot',
        imageBase64: pngBase64,
      };
    } else if (name !== 'snapshot' && name !== 'extract' && name !== 'new_tab') {
      throw new Error(`Unknown command: ${name}`);
    }

    const snap = await readPageSnapshot(wc);
    if (name === 'extract') {
      const html = (await wc
        .executeJavaScript('document.documentElement.outerHTML')
        .catch(() => '')) as string;
      const article = extractArticleWithReadability(html, snap.url);
      if (article && article.text.length >= 120) {
        snap.text = article.byline ? `By ${article.byline}\n\n${article.text}` : article.text;
      }
    }
    const warning = scanForInjection(snap);
    const body =
      name === 'extract'
        ? redactPii(extractReadableContent(snap)).text
        : redactPii(formatSnapshot(snap)).text;

    const text = [
      `Tab: ${target.tabId}`,
      actionNote ? `Action: ${actionNote}` : '',
      warning ? `WARNING: ${warning}` : '',
      body,
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      tabId: target.tabId,
      text,
      summary: actionNote || `${name} (${snap.title.slice(0, 32) || target.tabId})`,
    };
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
