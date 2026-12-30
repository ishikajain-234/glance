import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { CliBridgeStatus, CliEvent, CliPendingApproval } from '../shared/types';
import {
  checkAgentNavigationUrl,
  checkReadOnlyEvalExpression,
  checkUploadFilePath,
  DEFAULT_CLI_POLICY,
  detectSecretInText,
  isNonBrowserOrigin,
  scrubSecrets,
  SlidingWindowLimiter,
  validateAgentProfileName,
  verifyBearerTokenConstantTime,
  wrapUntrustedPageOutput,
  type CliSecurityPolicy,
} from './cli-security';
import {
  captureTabScreenshot,
  clickByQuery,
  clickRef,
  dblClickRef,
  dragRefToRef,
  evalReadOnlyExpression,
  exportPagePdf,
  goBack,
  hoverRef,
  openSafeUrl,
  pressKey,
  scrollPage,
  selectOptionRef,
  setViewportEmulation,
  typeIntoRef,
  uploadFileToRef,
  waitForPage,
} from './page-actions';
import {
  diffSnapshots,
  extractArticleWithReadability,
  extractReadableContent,
  formatSnapshot,
  readPageSnapshot,
  scanForInjection,
  type PageSnapshot,
} from './page-reader';
import { redactPii } from './redact';
import { isRiskyAction } from './risk';
import { analyzePageSeo, formatSeoMarkdown } from './seo';

export interface BridgeTarget {
  ensureAgentTab: (url?: string, profile?: string) => { tabId: string; wc: WebContents };
  getAgentTab: (tabId?: string) => { tabId: string; wc: WebContents } | null;
  closeAgentTab: (tabId: string) => boolean;
  countAgentTabs?: () => number;
  getConsoleLogs: (tabId: string) => string[];
  getNetworkLogs?: (tabId: string) => Array<{
    time: number;
    method: string;
    statusCode: number;
    resourceType: string;
    url: string;
    error?: string;
  }>;
  listTabsSummary: () => Array<{ id: string; title: string; url: string; mode: string; active: boolean }>;
  onStateChanged?: () => void;
  onApprovalRequested?: () => void;
  onShutdownRequested?: () => void;
}

/**
 * Pure request validator for the localhost CLI/MCP bridge (constant-time comparison).
 */
export function isAuthorizedBridgeRequest(
  authHeader: string | undefined,
  expectedToken: string
): boolean {
  return verifyBearerTokenConstantTime(authHeader, expectedToken);
}

/**
 * Pure Host header check preventing DNS rebinding against the localhost bridge.
 */
export function isAllowedLocalHost(hostHeader: string | undefined, port: number | null): boolean {
  if (!hostHeader || port === null) return false;
  return hostHeader === `127.0.0.1:${port}` || hostHeader === `localhost:${port}`;
}

const MAX_BODY_BYTES = 256 * 1024;
const BODY_TIMEOUT_MS = 10_000;
const APPROVAL_TIMEOUT_MS = 60_000;
const MAX_AUDIT_LINES = 1000;

export class McpBridgeServer {
  private server: http.Server | null = null;
  private port: number | null = null;
  private token = crypto.randomBytes(24).toString('hex');
  private readonly infoPath: string;
  private readonly auditPath: string;
  private readonly headless: boolean;
  private paused = false;
  private totalCalls = 0;
  private blockedCalls = 0;
  private lastAgentTabId: string | null = null;
  private readonly recentEvents: CliEvent[] = [];
  private policy: CliSecurityPolicy;
  private readonly limiter: SlidingWindowLimiter;
  private readonly tabLocks = new Map<string, Promise<void>>();
  private readonly lastSnapshots = new Map<string, PageSnapshot>();
  private pendingApproval: (CliPendingApproval & { resolve: (allowed: boolean) => void }) | null = null;
  private approvalSeq = 0;

  constructor(
    private readonly target: BridgeTarget,
    initialPolicy?: Partial<CliSecurityPolicy>,
    paths?: { infoPath?: string; auditPath?: string; headless?: boolean }
  ) {
    this.infoPath = paths?.infoPath ?? path.join(os.homedir(), '.glance', 'bridge.json');
    this.auditPath = paths?.auditPath ?? path.join(os.homedir(), '.glance', 'cli-audit.jsonl');
    this.headless = Boolean(paths?.headless);
    this.policy = { ...DEFAULT_CLI_POLICY, ...(initialPolicy ?? {}) };
    this.limiter = new SlidingWindowLimiter(this.policy.maxCallsPerMinute, 60_000);
  }

  getPort(): number | null {
    return this.port;
  }

  getPolicy(): CliSecurityPolicy {
    return {
      ...this.policy,
      allowedDomains: [...this.policy.allowedDomains],
    };
  }

  updatePolicy(patch: Partial<CliSecurityPolicy>): void {
    this.policy = {
      ...this.policy,
      ...patch,
      allowedDomains: patch.allowedDomains ? [...patch.allowedDomains] : [...this.policy.allowedDomains],
    };
    this.limiter.setLimit(this.policy.maxCallsPerMinute);
    this.appendAudit('policy_update', '-', 'allowed', JSON.stringify(this.policy));
    this.target.onStateChanged?.();
  }

  /** Checks a URL against the active SSRF & domain firewall (also used by TabManager for agent redirects). */
  checkNavigationUrl(rawUrl: string): { allowed: boolean; reason?: string } {
    return checkAgentNavigationUrl(rawUrl, this.policy, this.port ? [this.port] : []);
  }

  getStatus(): CliBridgeStatus {
    return {
      port: this.port,
      paused: this.paused,
      totalCalls: this.totalCalls,
      blockedCalls: this.blockedCalls,
      activeTabId: this.lastAgentTabId,
      pendingApproval: this.pendingApproval
        ? {
            id: this.pendingApproval.id,
            tool: this.pendingApproval.tool,
            tabId: this.pendingApproval.tabId,
            reason: this.pendingApproval.reason,
            createdAt: this.pendingApproval.createdAt,
          }
        : null,
      policy: this.getPolicy(),
      auditLogPath: this.auditPath,
      recentEvents: [...this.recentEvents],
    };
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.pendingApproval) {
      this.resolveApproval(false);
    }
    this.appendAudit(paused ? 'bridge_paused' : 'bridge_resumed', '-', 'allowed', '');
    this.target.onStateChanged?.();
  }

  /** Generates a fresh bearer token and atomically rewrites ~/.glance/bridge.json (0600). */
  rotateToken(): void {
    this.token = crypto.randomBytes(24).toString('hex');
    this.writeBridgeInfoFile();
    this.recordEvent('rotate_token', '-', 'Rotated bridge bearer token', 'done');
    this.appendAudit('rotate_token', '-', 'allowed', 'Bearer token rotated by user');
  }

  /** Resolves a pending human-in-the-loop CLI approval card. */
  resolveApproval(allowed: boolean, approvalId?: string): boolean {
    if (!this.pendingApproval) return false;
    if (approvalId && this.pendingApproval.id !== approvalId) return false;
    const pending = this.pendingApproval;
    this.pendingApproval = null;
    pending.resolve(allowed);
    this.target.onStateChanged?.();
    return true;
  }

  private writeBridgeInfoFile(): void {
    if (this.port === null) return;
    fs.mkdirSync(path.dirname(this.infoPath), { recursive: true });
    fs.writeFileSync(
      this.infoPath,
      JSON.stringify(
        { port: this.port, token: this.token, pid: process.pid, headless: this.headless },
        null,
        2
      ),
      { encoding: 'utf8', mode: 0o600 }
    );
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
    this.writeBridgeInfoFile();
    return this.port ?? 0;
  }

  stop(): void {
    if (this.pendingApproval) this.resolveApproval(false);
    try {
      if (fs.existsSync(this.infoPath)) fs.unlinkSync(this.infoPath);
    } catch {
      // ignore cleanup error
    }
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  private recordEvent(
    tool: string,
    tabId: string,
    summary: string,
    status: CliEvent['status']
  ): void {
    this.totalCalls += 1;
    if (status === 'blocked' || status === 'denied') this.blockedCalls += 1;
    this.recentEvents.unshift({ time: Date.now(), tool, tabId, summary, status });
    if (this.recentEvents.length > 25) this.recentEvents.pop();
    this.target.onStateChanged?.();
  }

  private appendAudit(
    tool: string,
    tabId: string,
    decision: 'allowed' | 'approved' | 'denied' | 'blocked' | 'error',
    detail: string
  ): void {
    try {
      fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
      const entry = JSON.stringify({
        ts: new Date().toISOString(),
        tool,
        tabId,
        decision,
        detail: scrubSecrets(detail).text.slice(0, 240),
      });
      fs.appendFileSync(this.auditPath, `${entry}\n`, { encoding: 'utf8', mode: 0o600 });
      // Periodically trim if the log grows past MAX_AUDIT_LINES * 1.25
      if (this.totalCalls % 100 === 0 && fs.existsSync(this.auditPath)) {
        const lines = fs.readFileSync(this.auditPath, 'utf8').trim().split('\n');
        if (lines.length > MAX_AUDIT_LINES) {
          fs.writeFileSync(
            this.auditPath,
            `${lines.slice(-MAX_AUDIT_LINES).join('\n')}\n`,
            { encoding: 'utf8', mode: 0o600 }
          );
        }
      }
    } catch {
      // never fail a command solely because audit disk write failed
    }
  }

  private readRecentAudit(limit = 20): string {
    try {
      if (!fs.existsSync(this.auditPath)) return '(no audit records yet)';
      const lines = fs.readFileSync(this.auditPath, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-Math.max(1, Math.min(100, limit))).join('\n') || '(no audit records yet)';
    } catch {
      return '(audit log unreadable)';
    }
  }

  /** Serializes commands targeting the same agent tab so parallel calls never collide. */
  private async withTabLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tabLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const next = prev.then(() => gate);
    this.tabLocks.set(key, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.tabLocks.get(key) === next) this.tabLocks.delete(key);
    }
  }

  private async requestHumanApproval(tool: string, tabId: string, reason: string): Promise<boolean> {
    if (this.headless) {
      throw new SecurityBlockedError(
        'denied',
        `Blocked in headless mode (no GUI to approve interactively): ${reason}. Open Glance GUI to approve.`
      );
    }
    // Only one approval prompt at a time — reject overlapping risky requests safely
    if (this.pendingApproval) {
      throw new Error('Another risky CLI action is already awaiting human approval in Glance.');
    }
    const id = `cli-apr-${++this.approvalSeq}`;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingApproval?.id === id) {
          this.pendingApproval = null;
          this.target.onStateChanged?.();
          resolve(false);
        }
      }, APPROVAL_TIMEOUT_MS);

      this.pendingApproval = {
        id,
        tool,
        tabId,
        reason,
        createdAt: Date.now(),
        resolve: (allowed: boolean) => {
          clearTimeout(timer);
          resolve(allowed);
        },
      };
      this.target.onStateChanged?.();
      this.target.onApprovalRequested?.();
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, payload: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        ...(extraHeaders ?? {}),
      });
      res.end(JSON.stringify(payload));
    };

    // Layer 1a: DNS rebinding + cross-origin browser fetch rejection
    if (!isAllowedLocalHost(req.headers.host, this.port)) {
      this.appendAudit('http', '-', 'blocked', `Forbidden Host: ${String(req.headers.host ?? '')}`);
      send(403, { error: 'Forbidden host' });
      return;
    }

    if (!isNonBrowserOrigin(req.headers.origin, req.headers.referer)) {
      this.recordEvent('http', '-', 'Blocked cross-origin browser request', 'blocked');
      this.appendAudit('http', '-', 'blocked', `Blocked Origin/Referer: ${req.headers.origin ?? req.headers.referer}`);
      send(403, { error: 'Browser-origin requests to Glance CLI bridge are forbidden' });
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      send(200, {
        ok: true,
        headless: this.headless,
        paused: this.paused,
        blockedCalls: this.blockedCalls,
        policy: this.getPolicy(),
      });
      return;
    }

    if (req.method === 'POST' && req.url === '/shutdown') {
      if (!isAuthorizedBridgeRequest(req.headers.authorization, this.token)) {
        send(401, { error: 'Unauthorized' });
        return;
      }
      if (!this.headless) {
        send(409, { ok: false, error: 'Refusing to shut down interactive GUI Glance window via CLI.' });
        return;
      }
      this.appendAudit('daemon_shutdown', '-', 'allowed', 'Headless daemon stopped via CLI');
      send(200, { ok: true, text: 'Glance headless daemon stopping.' });
      setTimeout(() => this.target.onShutdownRequested?.(), 80);
      return;
    }

    if (req.method !== 'POST' || req.url !== '/command') {
      send(404, { error: 'Not found' });
      return;
    }

    // Layer 1b: Constant-time bearer authentication
    if (!isAuthorizedBridgeRequest(req.headers.authorization, this.token)) {
      this.recordEvent('auth', '-', 'Rejected unauthorized request', 'blocked');
      this.appendAudit('auth', '-', 'blocked', 'Invalid or missing bearer token');
      send(401, { error: 'Unauthorized' });
      return;
    }

    // Layer 1c: Strict JSON content type
    const ct = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!ct.includes('application/json')) {
      send(415, { ok: false, error: 'Expected Content-Type: application/json' });
      return;
    }

    if (this.paused) {
      this.appendAudit('paused', '-', 'blocked', 'Bridge paused by user');
      send(423, { ok: false, error: 'CLI bridge is paused by user in Glance UI.' });
      return;
    }

    // Layer 5a: Sliding-window rate limit
    const rate = this.limiter.checkAndRecord();
    if (!rate.allowed) {
      const retrySec = String(Math.ceil(rate.retryAfterMs / 1000));
      this.recordEvent('rate_limit', '-', `Rate limit exceeded (retry ${retrySec}s)`, 'blocked');
      this.appendAudit('rate_limit', '-', 'blocked', `Exceeded ${this.policy.maxCallsPerMinute}/min`);
      send(
        429,
        { ok: false, error: `Rate limit exceeded (${this.policy.maxCallsPerMinute} calls/min). Retry in ${retrySec}s.` },
        { 'Retry-After': retrySec }
      );
      return;
    }

    let cmdName = '';
    let tabIdForLog = '-';
    try {
      const rawBody = await readBody(req);
      const parsed = JSON.parse(rawBody || '{}') as { name?: string; args?: Record<string, unknown> };
      cmdName = typeof parsed.name === 'string' ? parsed.name.trim() : '';
      const args = typeof parsed.args === 'object' && parsed.args !== null ? parsed.args : {};
      const result = await this.executeCommand(cmdName, args);
      tabIdForLog = result.tabId ?? '-';
      this.recordEvent(cmdName || 'unknown', tabIdForLog, result.summary, result.eventStatus ?? 'done');
      this.appendAudit(cmdName || 'unknown', tabIdForLog, result.auditDecision ?? 'allowed', result.summary);
      send(200, {
        ok: true,
        tabId: result.tabId,
        text: result.text,
        ...(result.imageBase64 ? { imageBase64: result.imageBase64, mimeType: 'image/png' } : {}),
        ...(result.pdfBase64 ? { pdfBase64: result.pdfBase64, mimeType: 'application/pdf' } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isSecurityBlock = err instanceof SecurityBlockedError;
      const status: CliEvent['status'] = isSecurityBlock
        ? err.kind === 'denied'
          ? 'denied'
          : 'blocked'
        : 'error';
      const httpCode = isSecurityBlock ? 403 : 400;
      this.recordEvent(cmdName || 'error', tabIdForLog, message.slice(0, 90), status);
      this.appendAudit(cmdName || 'error', tabIdForLog, isSecurityBlock ? err.kind : 'error', message);
      send(httpCode, { ok: false, error: message });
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
    const existing = this.target.getAgentTab();
    if (existing) return existing;
    this.enforceMaxAgentTabs();
    return this.target.ensureAgentTab();
  }

  private enforceMaxAgentTabs(): void {
    const current = this.target.countAgentTabs ? this.target.countAgentTabs() : 0;
    if (current >= this.policy.maxAgentTabs) {
      throw new SecurityBlockedError(
        'blocked',
        `Agent tab limit reached (${this.policy.maxAgentTabs}). Close an existing agent tab before opening a new one.`
      );
    }
  }

  private async executeCommand(
    name: string,
    args: Record<string, unknown>
  ): Promise<{
    tabId: string | null;
    text: string;
    summary: string;
    imageBase64?: string;
    pdfBase64?: string;
    eventStatus?: CliEvent['status'];
    auditDecision?: 'allowed' | 'approved';
  }> {
    if (name === 'security_status' || name === 'audit') {
      const limit = typeof args.limit === 'number' ? args.limit : 20;
      const summaryObj = {
        policy: this.getPolicy(),
        totalCalls: this.totalCalls,
        blockedCalls: this.blockedCalls,
        paused: this.paused,
        auditLogPath: this.auditPath,
      };
      const text =
        name === 'audit'
          ? `Glance CLI Audit Log (${this.auditPath}):\n${this.readRecentAudit(limit)}`
          : JSON.stringify(summaryObj, null, 2);
      return { tabId: null, text, summary: name === 'audit' ? 'Read audit log' : 'Checked security status' };
    }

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
      if (!closed) {
        throw new SecurityBlockedError(
          'blocked',
          `Cannot close "${id}": only isolated agent tabs can be closed via CLI.`
        );
      }
      this.lastSnapshots.delete(id);
      if (this.lastAgentTabId === id) this.lastAgentTabId = null;
      return { tabId: id, text: `Closed agent tab ${id}`, summary: `Closed ${id}` };
    }

    // Layer 2: SSRF & Domain Firewall before opening any URL
    if (name === 'new_tab' && typeof args.url === 'string' && args.url.trim()) {
      const check = this.checkNavigationUrl(args.url.trim());
      if (!check.allowed) throw new SecurityBlockedError('blocked', check.reason || 'Navigation blocked');
    }
    if (name === 'open') {
      const check = this.checkNavigationUrl(String(args.url ?? ''));
      if (!check.allowed) throw new SecurityBlockedError('blocked', check.reason || 'Navigation blocked');
    }

    let target: { tabId: string; wc: WebContents };
    let actionNote = '';

    if (name === 'new_tab') {
      this.enforceMaxAgentTabs();
      const startUrl = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined;
      const profile = validateAgentProfileName(args.profile);
      target = this.target.ensureAgentTab(startUrl, profile);
      if (startUrl) {
        for (let i = 0; i < 20 && target.wc.isLoading(); i++) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      actionNote = `Opened isolated agent tab ${target.tabId}${profile ? ` (profile: ${profile})` : ''}${startUrl ? ` at ${startUrl}` : ''}`;
    } else {
      target = this.resolveTargetTab(args.tabId);
    }

    this.lastAgentTabId = target.tabId;

    // Layer 5b: Per-tab concurrency mutex
    return this.withTabLock(target.tabId, async () => {
      const wc = target.wc;
      let humanApproved = false;
      const prevSnap = this.lastSnapshots.get(target.tabId) ?? null;

      // Layer 4: Risky-action + secret-typing + file-upload + prompt-injection human approval gate
      const isMutating =
        name === 'click' ||
        name === 'dblclick' ||
        name === 'drag' ||
        name === 'upload' ||
        name === 'click_selector' ||
        name === 'hover' ||
        name === 'type' ||
        name === 'select' ||
        name === 'press_key';

      let verifiedUploadPath = '';
      if (name === 'upload') {
        const upCheck = checkUploadFilePath(String(args.filePath ?? ''));
        if (!upCheck.allowed || !upCheck.resolvedPath) {
          throw new SecurityBlockedError('blocked', upCheck.reason || 'File upload blocked');
        }
        verifiedUploadPath = upCheck.resolvedPath;
      }

      if (name === 'eval') {
        const evalCheck = checkReadOnlyEvalExpression(String(args.expression ?? ''));
        if (!evalCheck.allowed) {
          throw new SecurityBlockedError('blocked', evalCheck.reason || 'Blocked eval expression');
        }
      }

      if (isMutating && this.policy.requireApprovalOnRisky) {
        const currentSnap = prevSnap ?? (await readPageSnapshot(wc));
        const reasons: string[] = [];

        const riskyReason = isRiskyAction(
          { name: name === 'dblclick' ? 'click' : name, args },
          currentSnap
        );
        if (riskyReason) reasons.push(riskyReason);

        if (name === 'upload') {
          reasons.push(`Uploading local file "${path.basename(verifiedUploadPath)}" to webpage`);
        }

        if (name === 'click_selector') {
          const queryText = `${String(args.selector ?? '')} ${String(args.text ?? '')}`;
          if (/\b(buy|purchase|checkout|pay|delete|remove|destroy|confirm|submit|send|transfer|authorize|grant|approve|revoke)\b/i.test(queryText)) {
            reasons.push(`Clicking sensitive selector/text "${queryText.trim().slice(0, 50)}"`);
          }
        }

        if (name === 'type') {
          const secretReason = detectSecretInText(String(args.text ?? ''));
          if (secretReason) reasons.push(secretReason);
        }

        const injWarning = scanForInjection(currentSnap);
        if (injWarning) {
          reasons.push(`Prompt-injection pattern detected on page while attempting "${name}"`);
        }

        if (reasons.length > 0) {
          const combinedReason = reasons.join(' · ');
          const allowed = await this.requestHumanApproval(name, target.tabId, combinedReason);
          if (!allowed) {
            throw new SecurityBlockedError('denied', `Denied by user (or timed out): ${combinedReason}`);
          }
          humanApproved = true;
        }
      }

      if (name === 'open') {
        actionNote = await openSafeUrl(wc, String(args.url ?? ''));
      } else if (name === 'click') {
        actionNote = await clickRef(wc, Number(args.ref));
      } else if (name === 'dblclick') {
        actionNote = await dblClickRef(wc, Number(args.ref));
      } else if (name === 'drag') {
        actionNote = await dragRefToRef(wc, Number(args.fromRef), Number(args.toRef));
      } else if (name === 'upload') {
        actionNote = await uploadFileToRef(wc, Number(args.ref), verifiedUploadPath);
      } else if (name === 'hover') {
        actionNote = await hoverRef(wc, Number(args.ref));
      } else if (name === 'click_selector') {
        actionNote = await clickByQuery(wc, {
          selector: typeof args.selector === 'string' ? args.selector : undefined,
          text: typeof args.text === 'string' ? args.text : undefined,
        });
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
          selector: typeof args.selector === 'string' ? args.selector : undefined,
        });
      } else if (name === 'eval') {
        const rawOut = await evalReadOnlyExpression(wc, String(args.expression ?? ''));
        const safeOut = scrubSecrets(redactPii(rawOut).text).text;
        return {
          tabId: target.tabId,
          text: wrapUntrustedPageOutput(safeOut, null),
          summary: `Evaluated read-only expression`,
        };
      } else if (name === 'pdf') {
        const pdfBase64 = await exportPagePdf(wc);
        return {
          tabId: target.tabId,
          text: `Exported PDF of ${target.tabId} (${scrubSecrets(wc.getURL()).text})`,
          summary: 'Exported PDF',
          pdfBase64,
        };
      } else if (name === 'viewport') {
        actionNote = setViewportEmulation(wc, {
          width: args.width !== undefined ? Number(args.width) : undefined,
          height: args.height !== undefined ? Number(args.height) : undefined,
          mobile: typeof args.mobile === 'boolean' ? args.mobile : undefined,
          reset: Boolean(args.reset),
        });
        return { tabId: target.tabId, text: `Tab: ${target.tabId}\n${actionNote}`, summary: actionNote };
      } else if (name === 'scroll') {
        const d = args.direction;
        const dir = d === 'up' || d === 'down' || d === 'top' || d === 'bottom' ? d : 'down';
        actionNote = await scrollPage(wc, dir);
      } else if (name === 'back') {
        actionNote = await goBack(wc);
      } else if (name === 'console') {
        const rawLogs = this.target.getConsoleLogs(target.tabId).join('\n');
        const scrubbed = scrubSecrets(redactPii(rawLogs).text).text;
        return {
          tabId: target.tabId,
          text: scrubbed || '(no console messages recorded in this tab)',
          summary: `Read console logs`,
        };
      } else if (name === 'network') {
        const entries = this.target.getNetworkLogs ? this.target.getNetworkLogs(target.tabId) : [];
        const onlyFailed = Boolean(args.onlyFailed);
        const filtered = onlyFailed
          ? entries.filter((e) => e.statusCode === 0 || e.statusCode >= 400 || Boolean(e.error))
          : entries;
        const lines = filtered.slice(-40).map((e) => {
          const st = e.error ? `ERR(${e.error})` : String(e.statusCode);
          return `${st} ${e.method} [${e.resourceType}] ${scrubSecrets(e.url).text}`;
        });
        return {
          tabId: target.tabId,
          text: lines.length > 0 ? lines.join('\n') : '(no matching network requests recorded)',
          summary: `Read ${lines.length} network requests${onlyFailed ? ' (failed)' : ''}`,
        };
      } else if (name === 'seo') {
        const report = await analyzePageSeo(wc);
        const scrubbed = scrubSecrets(redactPii(formatSeoMarkdown(report)).text).text;
        return {
          tabId: target.tabId,
          text: scrubbed,
          summary: `SEO score ${report.score}/100`,
        };
      } else if (name === 'screenshot') {
        const pngBase64 = await captureTabScreenshot(wc);
        return {
          tabId: target.tabId,
          text: `Captured PNG screenshot of ${target.tabId} (${scrubSecrets(wc.getURL()).text})`,
          summary: 'Captured screenshot',
          imageBase64: pngBase64,
        };
      } else if (name !== 'snapshot' && name !== 'extract' && name !== 'new_tab') {
        throw new Error(`Unknown command: ${name}`);
      }

      const snap = await readPageSnapshot(wc);
      this.lastSnapshots.set(target.tabId, snap);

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
      const wantDiff =
        prevSnap !== null &&
        prevSnap.url === snap.url &&
        ((name === 'snapshot' && Boolean(args.diff)) || isMutating);
      const rawBody =
        name === 'extract'
          ? extractReadableContent(snap)
          : wantDiff && prevSnap
            ? diffSnapshots(prevSnap, snap)
            : formatSnapshot(snap);

      // Layer 3: PII + Secret scrubbing on every outbound payload
      const piiRedacted = redactPii(rawBody).text;
      const secretScrubbed = scrubSecrets(piiRedacted);
      const scrubNote =
        secretScrubbed.redactedCount > 0
          ? `Redacted ${secretScrubbed.redactedCount} secret(s) (${secretScrubbed.kinds.join(', ')})`
          : '';

      // Layer 6: Explicit untrusted-webpage sandboxing delimiters
      const sandboxed = wrapUntrustedPageOutput(secretScrubbed.text, warning);

      const text = [
        `Tab: ${target.tabId}`,
        actionNote ? `Action: ${actionNote}` : '',
        scrubNote ? `Security: ${scrubNote}` : '',
        sandboxed,
      ]
        .filter(Boolean)
        .join('\n\n');

      return {
        tabId: target.tabId,
        text,
        summary: actionNote || `${name} (${snap.title.slice(0, 32) || target.tabId})`,
        eventStatus: humanApproved ? 'approved' : 'done',
        auditDecision: humanApproved ? 'approved' : 'allowed',
      };
    });
  }
}

class SecurityBlockedError extends Error {
  constructor(
    readonly kind: 'blocked' | 'denied',
    message: string
  ) {
    super(message);
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        req.destroy();
        reject(new Error('Request body timed out'));
      }
    }, BODY_TIMEOUT_MS);

    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY_BYTES && !settled) {
        settled = true;
        clearTimeout(timer);
        req.destroy();
        reject(new Error('Request body too large (max 256 KB)'));
      }
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(data);
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}
