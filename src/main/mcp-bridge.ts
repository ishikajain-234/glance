import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import { clickRef, goBack, openSafeUrl, scrollPage, typeIntoRef } from './page-actions';
import { formatSnapshot, readPageSnapshot, scanForInjection } from './page-reader';
import { redactPii } from './redact';

export interface BridgeTarget {
  ensureAgentTab: () => { tabId: string; wc: WebContents };
  getActiveAgentTab: () => { tabId: string; wc: WebContents } | null;
  listTabsSummary: () => Array<{ id: string; title: string; url: string; mode: string }>;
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

export class McpBridgeServer {
  private server: http.Server | null = null;
  private port: number | null = null;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private readonly infoPath = path.join(os.homedir(), '.glance', 'bridge.json');

  constructor(private readonly target: BridgeTarget) {}

  getPort(): number | null {
    return this.port;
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

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    if (req.method === 'GET' && req.url === '/health') {
      send(200, { ok: true, pid: process.pid });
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

    try {
      const rawBody = await readBody(req);
      const parsed = JSON.parse(rawBody || '{}') as { name?: string; args?: Record<string, unknown> };
      const output = await this.executeCommand(parsed.name ?? '', parsed.args ?? {});
      send(200, { ok: true, text: output });
    } catch (err) {
      send(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async executeCommand(name: string, args: Record<string, unknown>): Promise<string> {
    if (name === 'list_tabs') {
      return JSON.stringify(this.target.listTabsSummary(), null, 2);
    }

    const active = this.target.getActiveAgentTab() ?? this.target.ensureAgentTab();
    const wc = active.wc;

    let actionNote = '';
    if (name === 'open') {
      actionNote = await openSafeUrl(wc, String(args.url ?? ''));
    } else if (name === 'click') {
      actionNote = await clickRef(wc, Number(args.ref));
    } else if (name === 'type') {
      actionNote = await typeIntoRef(wc, Number(args.ref), String(args.text ?? ''), Boolean(args.submit));
    } else if (name === 'scroll') {
      actionNote = await scrollPage(wc, args.direction === 'up' ? 'up' : 'down');
    } else if (name === 'back') {
      actionNote = await goBack(wc);
    } else if (name !== 'snapshot') {
      throw new Error(`Unknown command: ${name}`);
    }

    const snap = await readPageSnapshot(wc);
    const warning = scanForInjection(snap);
    const safeSnap = redactPii(formatSnapshot(snap)).text;

    return [
      actionNote ? `Action: ${actionNote}` : '',
      warning ? `WARNING: ${warning}` : '',
      safeSnap,
    ]
      .filter(Boolean)
      .join('\n\n');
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
