#!/usr/bin/env node
/**
 * Zero-dependency MCP (Model Context Protocol) stdio server for AI CLI agents
 * (Claude Code, Gemini CLI, Codex). Speaks JSON-RPC 2.0 over stdin/stdout and
 * forwards browser tool calls to Glance's authenticated localhost bridge.
 *
 * IMPORTANT: Never use console.log() here — stdout is the JSON-RPC stream.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const BRIDGE_FILE = path.join(os.homedir(), '.glance', 'bridge.json');

const TAB_ID_PROP = {
  tabId: {
    type: 'string',
    description: 'Optional isolated agent tabId (e.g. tab-2). Defaults to active agent tab.',
  },
};

const TOOLS = [
  {
    name: 'browser_tabs',
    description: 'List all open Glance tabs (showing id, title, url, mode, active).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_new_tab',
    description: 'Create a new isolated agent tab (never shares user personal cookies) and optionally open a URL.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Optional initial http(s) URL' } },
    },
  },
  {
    name: 'browser_close_tab',
    description: 'Close a specific isolated agent tab by tabId.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string' } },
      required: ['tabId'],
    },
  },
  {
    name: 'browser_open',
    description: 'Open a safe http(s) URL in an isolated Glance agent tab and return a numbered snapshot.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'URL to open' }, ...TAB_ID_PROP },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description: 'Return interactive [ref] elements and PII-redacted text of an agent tab.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
  {
    name: 'browser_extract',
    description: 'Extract clean readable markdown content and links from the current agent page.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
  {
    name: 'browser_click',
    description: 'Click an element by its [ref] number from the latest snapshot.',
    inputSchema: {
      type: 'object',
      properties: { ref: { type: 'integer', description: 'Element ref number' }, ...TAB_ID_PROP },
      required: ['ref'],
    },
  },
  {
    name: 'browser_type',
    description: 'Type text into an input [ref] and optionally press Enter.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'integer' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
        ...TAB_ID_PROP,
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'browser_select',
    description: 'Choose an option by value or visible label on a <select> element [ref].',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'integer' },
        value: { type: 'string' },
        ...TAB_ID_PROP,
      },
      required: ['ref', 'value'],
    },
  },
  {
    name: 'browser_press_key',
    description: 'Press a keyboard key (Enter, Escape, Tab, ArrowDown, ArrowUp, Backspace).',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' }, ...TAB_ID_PROP },
      required: ['key'],
    },
  },
  {
    name: 'browser_wait',
    description: 'Wait up to 5000ms or until specific text appears on the page.',
    inputSchema: {
      type: 'object',
      properties: {
        ms: { type: 'integer' },
        text: { type: 'string' },
        ...TAB_ID_PROP,
      },
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page up, down, top, or bottom.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] },
        ...TAB_ID_PROP,
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_back',
    description: 'Navigate back in the agent tab history.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
  {
    name: 'browser_console',
    description: 'Read recent console messages and JavaScript errors from the agent tab.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a PNG screenshot of the agent tab for visual debugging.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
  {
    name: 'browser_seo',
    description: 'Run an instant zero-key technical SEO audit (score 0-100, meta, headings, alt tags, JSON-LD) on the active agent tab.',
    inputSchema: { type: 'object', properties: { ...TAB_ID_PROP } },
  },
];

const TOOL_MAP: Record<string, string> = {
  browser_tabs: 'list_tabs',
  browser_new_tab: 'new_tab',
  browser_close_tab: 'close_tab',
  browser_open: 'open',
  browser_snapshot: 'snapshot',
  browser_extract: 'extract',
  browser_click: 'click',
  browser_type: 'type',
  browser_select: 'select',
  browser_press_key: 'press_key',
  browser_wait: 'wait',
  browser_scroll: 'scroll',
  browser_back: 'back',
  browser_console: 'console',
  browser_screenshot: 'screenshot',
  browser_seo: 'seo',
};

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface BridgeReply {
  ok?: boolean;
  text?: string;
  error?: string;
  imageBase64?: string;
  mimeType?: string;
}

function writeResponse(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function forwardToGlance(name: string, args: Record<string, unknown>): Promise<BridgeReply> {
  if (!fs.existsSync(BRIDGE_FILE)) {
    throw new Error('Glance is not running. Start it with `npm start` in ~/Projects/glance.');
  }
  const info = JSON.parse(fs.readFileSync(BRIDGE_FILE, 'utf8')) as { port: number; token: string };
  const res = await fetch(`http://127.0.0.1:${info.port}/command`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${info.token}`,
    },
    body: JSON.stringify({ name, args }),
  });
  const data = (await res.json()) as BridgeReply;
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Glance bridge HTTP ${res.status}`);
  }
  return data;
}

async function handleMessage(msg: RpcRequest): Promise<void> {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // Notification — no reply expected

  try {
    if (method === 'initialize') {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'glance', version: '0.2.0' },
        },
      });
      return;
    }

    if (method === 'tools/list') {
      writeResponse({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(params?.name ?? '');
      const cmd = TOOL_MAP[toolName];
      if (!cmd) throw new Error(`Unknown MCP tool: ${toolName}`);
      const args = (typeof params?.arguments === 'object' && params.arguments !== null
        ? params.arguments
        : {}) as Record<string, unknown>;
      const reply = await forwardToGlance(cmd, args);
      const content: Array<Record<string, unknown>> = [
        { type: 'text', text: reply.text ?? '' },
      ];
      if (reply.imageBase64) {
        content.push({
          type: 'image',
          data: reply.imageBase64,
          mimeType: reply.mimeType ?? 'image/png',
        });
      }
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: { content },
      });
      return;
    }

    writeResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    writeResponse({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed) as RpcRequest;
    void handleMessage(parsed);
  } catch {
    console.error('Invalid JSON-RPC line received');
  }
});
