#!/usr/bin/env node
/**
 * Zero-dependency terminal CLI for AI coding agents & shell workflows
 * (Claude Code, Codex, Gemini CLI, bash scripts) to control isolated Glance tabs.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BRIDGE_FILE = path.join(os.homedir(), '.glance', 'bridge.json');

interface ParsedArgs {
  cmd: string;
  positionals: string[];
  tabId?: string;
  submit: boolean;
  json: boolean;
  ms?: number;
  text?: string;
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  let tabId: string | undefined;
  let submit = false;
  let json = false;
  let ms: number | undefined;
  let text: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tab' && argv[i + 1]) {
      tabId = argv[++i];
    } else if (a === '--submit') {
      submit = true;
    } else if (a === '--json') {
      json = true;
    } else if (a === '--ms' && argv[i + 1]) {
      ms = Number(argv[++i]);
    } else if (a === '--text' && argv[i + 1]) {
      text = argv[++i];
    } else {
      positionals.push(a);
    }
  }

  return {
    cmd: positionals[0] ?? 'help',
    positionals: positionals.slice(1),
    tabId,
    submit,
    json,
    ms,
    text,
  };
}

function readBridgeInfo(): { port: number; token: string; pid: number } {
  if (!fs.existsSync(BRIDGE_FILE)) {
    throw new Error('Glance is not running. Start it with `npm start` in ~/Projects/glance.');
  }
  return JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8')) as {
    port: number;
    token: string;
    pid: number;
  };
}

function printUsage(): void {
  process.stdout.write(
    [
      'Glance CLI — Browser for AI CLI Agents',
      '',
      'Usage: glance-cli <command> [args] [--tab <id>] [--json]',
      '',
      'Commands:',
      '  status                      Check Glance bridge status',
      '  tabs                        List open tabs',
      '  new [url]                   Open new isolated agent tab',
      '  close <tabId>               Close an isolated agent tab',
      '  open <url>                  Navigate agent tab to http(s) URL',
      '  snapshot                    Read interactive [ref]s + page text',
      '  extract                     Extract clean Markdown + links',
      '  click <ref>                 Click element [ref]',
      '  type <ref> <text> [--submit] Type text into input [ref]',
      '  select <ref> <value>        Select dropdown option [ref]',
      '  key <Enter|Escape|Tab|...>  Press keyboard key',
      '  wait [--ms N] [--text S]    Wait N ms or until text S appears',
      '  scroll <up|down|top|bottom> Scroll page',
      '  back                        Go back',
      '  console                     Print recent browser console logs',
      '  seo                         Audit on-page SEO (score, meta, H1, alt, schema)',
      '  screenshot [file.png]       Capture PNG screenshot',
      '',
    ].join('\n')
  );
}

async function run(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.cmd === 'help' || parsed.cmd === '--help' || parsed.cmd === '-h') {
    printUsage();
    return;
  }

  const info = readBridgeInfo();

  if (parsed.cmd === 'status') {
    const res = await fetch(`http://127.0.0.1:${info.port}/health`);
    const data = await res.json();
    process.stdout.write(`${JSON.stringify({ port: info.port, ...(data as object) }, null, 2)}\n`);
    return;
  }

  const map: Record<string, { name: string; args: Record<string, unknown> }> = {
    tabs: { name: 'list_tabs', args: {} },
    new: { name: 'new_tab', args: { url: parsed.positionals[0] } },
    close: { name: 'close_tab', args: { tabId: parsed.positionals[0] ?? parsed.tabId } },
    open: { name: 'open', args: { url: parsed.positionals[0], tabId: parsed.tabId } },
    snapshot: { name: 'snapshot', args: { tabId: parsed.tabId } },
    extract: { name: 'extract', args: { tabId: parsed.tabId } },
    click: { name: 'click', args: { ref: Number(parsed.positionals[0]), tabId: parsed.tabId } },
    type: {
      name: 'type',
      args: {
        ref: Number(parsed.positionals[0]),
        text: parsed.positionals[1] ?? '',
        submit: parsed.submit,
        tabId: parsed.tabId,
      },
    },
    select: {
      name: 'select',
      args: {
        ref: Number(parsed.positionals[0]),
        value: parsed.positionals[1] ?? '',
        tabId: parsed.tabId,
      },
    },
    key: { name: 'press_key', args: { key: parsed.positionals[0] ?? 'Enter', tabId: parsed.tabId } },
    wait: { name: 'wait', args: { ms: parsed.ms, text: parsed.text, tabId: parsed.tabId } },
    scroll: { name: 'scroll', args: { direction: parsed.positionals[0] ?? 'down', tabId: parsed.tabId } },
    back: { name: 'back', args: { tabId: parsed.tabId } },
    console: { name: 'console', args: { tabId: parsed.tabId } },
    seo: { name: 'seo', args: { tabId: parsed.tabId } },
    screenshot: { name: 'screenshot', args: { tabId: parsed.tabId } },
  };

  const spec = map[parsed.cmd];
  if (!spec) {
    process.stderr.write(`Unknown command: ${parsed.cmd}\n`);
    printUsage();
    process.exit(1);
  }

  const res = await fetch(`http://127.0.0.1:${info.port}/command`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${info.token}`,
    },
    body: JSON.stringify(spec),
  });
  const reply = (await res.json()) as {
    ok?: boolean;
    tabId?: string;
    text?: string;
    imageBase64?: string;
    error?: string;
  };
  if (!res.ok || !reply.ok) {
    process.stderr.write(`Error: ${reply.error || `HTTP ${res.status}`}\n`);
    process.exit(1);
  }

  if (parsed.cmd === 'screenshot' && reply.imageBase64) {
    const outPath = path.resolve(parsed.positionals[0] || 'glance-screenshot.png');
    fs.writeFileSync(outPath, Buffer.from(reply.imageBase64, 'base64'));
    process.stdout.write(
      parsed.json
        ? `${JSON.stringify({ ok: true, tabId: reply.tabId, file: outPath })}\n`
        : `Saved screenshot to ${outPath}\n`
    );
    return;
  }

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
  } else {
    process.stdout.write(`${reply.text ?? ''}\n`);
  }
}

if (require.main === module) {
  run().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
