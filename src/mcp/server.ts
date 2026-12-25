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

const TOOLS = [
  {
    name: 'browser_open',
    description: 'Open a safe http(s) URL in an isolated Glance agent tab and return a numbered snapshot.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'URL to open' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description: 'Return the current interactive elements and redacted text of the active Glance agent tab.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_click',
    description: 'Click an element by its [ref] number from the latest snapshot.',
    inputSchema: {
      type: 'object',
      properties: { ref: { type: 'integer', description: 'Element ref number' } },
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
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page up or down.',
    inputSchema: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['up', 'down'] } },
      required: ['direction'],
    },
  },
  {
    name: 'browser_back',
    description: 'Navigate back in the agent tab history.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const TOOL_MAP: Record<string, string> = {
  browser_open: 'open',
  browser_snapshot: 'snapshot',
  browser_click: 'click',
  browser_type: 'type',
  browser_scroll: 'scroll',
  browser_back: 'back',
};

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function writeResponse(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function forwardToGlance(name: string, args: Record<string, unknown>): Promise<string> {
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
  const data = (await res.json()) as { ok?: boolean; text?: string; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Glance bridge HTTP ${res.status}`);
  }
  return data.text ?? '';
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
          serverInfo: { name: 'glance', version: '0.1.0' },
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
      const text = await forwardToGlance(cmd, args);
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text }] },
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
