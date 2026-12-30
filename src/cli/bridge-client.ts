/**
 * Zero-dependency localhost bridge client + headless auto-launch helper
 * shared by `glance-cli` and `glance-mcp`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BRIDGE_FILE = path.join(os.homedir(), '.glance', 'bridge.json');

export interface BridgeInfo {
  port: number;
  token: string;
  pid: number;
  headless?: boolean;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads `~/.glance/bridge.json` if Glance is alive; removes stale bridge files automatically.
 */
export function readLiveBridgeInfo(bridgeFile = BRIDGE_FILE): BridgeInfo | null {
  if (!fs.existsSync(bridgeFile)) return null;
  try {
    const info = JSON.parse(fs.readFileSync(bridgeFile, 'utf8')) as BridgeInfo;
    if (!info || typeof info.port !== 'number' || typeof info.token !== 'string') return null;
    if (typeof info.pid === 'number' && !isProcessAlive(info.pid)) {
      try {
        fs.unlinkSync(bridgeFile);
      } catch {
        // ignore stale cleanup failure
      }
      return null;
    }
    return info;
  } catch {
    return null;
  }
}

async function isBridgeHealthy(port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function findGlanceProjectRoot(): string {
  // Compiled location is <root>/dist/src/cli/bridge-client.js
  const candidate = path.resolve(__dirname, '../../..');
  if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  return path.join(os.homedir(), 'Projects', 'glance');
}

function resolveElectronBinary(projectRoot: string): string | null {
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(projectRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
          path.join(projectRoot, 'node_modules/.bin/electron'),
        ]
      : [path.join(projectRoot, 'node_modules/.bin/electron')];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * Ensures Glance's localhost bridge is reachable. If Glance is not already open,
 * automatically spawns a detached `--headless` daemon and waits until `/health` responds.
 */
export async function ensureBridgeRunning(opts?: {
  autoStart?: boolean;
  timeoutMs?: number;
  bridgeFile?: string;
}): Promise<BridgeInfo> {
  const bridgeFile = opts?.bridgeFile ?? BRIDGE_FILE;
  const existing = readLiveBridgeInfo(bridgeFile);
  if (existing && (await isBridgeHealthy(existing.port))) {
    return existing;
  }

  if (opts?.autoStart === false) {
    throw new Error('Glance is not running. Start it with `npm start` or `glance-cli daemon start`.');
  }

  const projectRoot = findGlanceProjectRoot();
  const electronBin = resolveElectronBinary(projectRoot);
  if (!electronBin) {
    throw new Error(
      `Could not find Electron binary in ${projectRoot}. Run \`npm install && npm run build\` first.`
    );
  }

  const child = spawn(electronBin, [projectRoot, '--headless'], {
    cwd: projectRoot,
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, GLANCE_HEADLESS: '1' },
  });
  child.unref();

  const deadline = Date.now() + (opts?.timeoutMs ?? 12_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    const info = readLiveBridgeInfo(bridgeFile);
    if (info && (await isBridgeHealthy(info.port))) {
      return info;
    }
  }

  throw new Error('Timed out waiting for Glance headless daemon to start.');
}

/**
 * Gracefully stops a running headless Glance daemon via authenticated `POST /shutdown`.
 * Never kills an open interactive GUI Glance window.
 */
export async function stopHeadlessDaemon(bridgeFile = BRIDGE_FILE): Promise<string> {
  const info = readLiveBridgeInfo(bridgeFile);
  if (!info) return 'Glance daemon is not running.';
  const res = await fetch(`http://127.0.0.1:${info.port}/shutdown`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${info.token}` },
  });
  const data = (await res.json()) as { ok?: boolean; text?: string; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Shutdown failed (HTTP ${res.status})`);
  }
  return data.text || 'Glance headless daemon stopped.';
}
