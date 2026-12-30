/**
 * AI client supporting:
 * 1) Zero-key local Ollama (`http://127.0.0.1:11434`) by default when no API key is set.
 * 2) Optional Gemini API with task-based model orchestration (`store: false` on Interactions),
 *    automatic failover across healthy Gemini models on 429/503 capacity spikes,
 *    and `v1beta/models/:generateContent` fallback.
 */

import type { AiProviderMode } from '../shared/types';

export type AiTaskKind = 'ask' | 'summarize' | 'agent' | 'research';

const OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
const CCR_BASE_URL = 'http://127.0.0.1:3458';

export const MODEL_CHAIN_BY_TASK: Record<AiTaskKind, string[]> = {
  ask: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'],
  summarize: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'],
  agent: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.5-flash-lite', 'gemini-4-carbon'],
  research: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.5-flash-lite'],
};

export function selectModelForTask(task: AiTaskKind): string {
  return MODEL_CHAIN_BY_TASK[task][0];
}

export function getModelChainForTask(task: AiTaskKind): string[] {
  return [...MODEL_CHAIN_BY_TASK[task]];
}

export function isTransientCapacityError(status: number, message = ''): boolean {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  return /high demand|overloaded|temporarily|rate limit|quota|unavailable|resource exhausted/i.test(message);
}

export interface ToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiTurnResult {
  model: string;
  text: string;
  toolCall: { name: string; args: Record<string, unknown> } | null;
  tokens: number;
}

interface InteractionStep {
  type?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  content?: Array<{ type?: string; text?: string }>;
}

interface InteractionApiResponse {
  steps?: InteractionStep[];
  outputs?: InteractionStep[];
  usage?: {
    total_tokens?: number;
    total_input_tokens?: number;
    total_output_tokens?: number;
  };
  error?: { message?: string; code?: number };
}

interface GenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        functionCall?: { name?: string; args?: Record<string, unknown> };
      }>;
    };
  }>;
  usageMetadata?: {
    totalTokenCount?: number;
  };
  error?: { message?: string; code?: number };
}

interface ModelsListResponse {
  models?: Array<{
    name?: string;
    supportedGenerationMethods?: string[];
  }>;
  error?: { message?: string };
}

const discoveredModelsCache = new Map<string, string[]>();

interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>;
}

interface OllamaChatResponse {
  model?: string;
  message?: {
    role?: string;
    content?: string;
    tool_calls?: Array<{
      function?: { name?: string; arguments?: Record<string, unknown> | string };
    }>;
  };
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/**
 * Pure helper: selects the best locally installed Ollama chat model for the given task,
 * keeping fast `llama3.2` hot in RAM across chat & agent instead of slow 7B disk swaps.
 */
export function pickOllamaModel(models: string[], task: AiTaskKind): string | null {
  const chatModels = models.filter((m) => m && !/embed/i.test(m));
  if (chatModels.length === 0) return null;

  const preferredOrder =
    task === 'agent'
      ? ['glance-agent', 'glance-ai', 'qwen2.5-coder', 'llama3.2:latest', 'llama3.2:3b', 'llama3']
      : task === 'research'
        ? ['glance-ai', 'glance-agent', 'llama3.2:latest', 'llama3.2:3b', 'qwen2.5-coder', 'llama3']
        : ['glance-ai', 'llama3.2:3b', 'llama3.2:latest', 'qwen2.5-coder', 'llama3'];

  for (const prefix of preferredOrder) {
    const match = chatModels.find((m) => m.toLowerCase().startsWith(prefix));
    if (match) return match;
  }
  return chatModels[0];
}

/**
 * Pure helper: extracts a JSON tool invocation from plain text if a local model outputs
 * `<tool_call>{...}</tool_call>`, a fenced JSON block, or prose containing `{"name": "...", "arguments": {...}}`.
 */
export function parseToolCallFromText(
  content: string
): { name: string; args: Record<string, unknown> } | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];
  const toolCallTag = trimmed.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i);
  if (toolCallTag?.[1]) candidates.push(toolCallTag[1].trim());

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());

  candidates.push(trimmed);

  // Also scan for the first balanced {...} JSON object in case the model prefixed/suffixed prose.
  const firstBrace = trimmed.indexOf('{');
  if (firstBrace !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = firstBrace; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            candidates.push(trimmed.slice(firstBrace, i + 1));
            break;
          }
        }
      }
    }
  }

  for (const candidate of candidates) {
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(candidate) as {
        name?: unknown;
        tool?: unknown;
        arguments?: unknown;
        args?: unknown;
      };
      const name =
        typeof parsed.name === 'string'
          ? parsed.name
          : typeof parsed.tool === 'string'
            ? parsed.tool
            : null;
      if (!name) continue;
      const rawArgs = parsed.arguments ?? parsed.args;
      const args: Record<string, unknown> =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? { ...(rawArgs as Record<string, unknown>) }
          : {};
      if (typeof args.ref === 'string' && /^\d+$/.test(args.ref.trim())) {
        args.ref = Number(args.ref.trim());
      }
      return { name, args };
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * Pure parser for local Ollama `/api/chat` responses (including function tool_calls).
 */
export function parseOllamaChatResponse(data: OllamaChatResponse, model: string): AiTurnResult {
  const msg = data.message ?? {};
  const firstCall = msg.tool_calls?.[0]?.function;
  const text = (msg.content ?? '').trim();
  let toolCall: { name: string; args: Record<string, unknown> } | null = null;

  if (firstCall?.name) {
    let args: Record<string, unknown> = {};
    if (typeof firstCall.arguments === 'string') {
      try {
        args = JSON.parse(firstCall.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
    } else if (firstCall.arguments && typeof firstCall.arguments === 'object') {
      args = firstCall.arguments;
    }
    toolCall = { name: firstCall.name, args };
  } else {
    toolCall = parseToolCallFromText(text);
  }

  return {
    model: `ollama:${model}`,
    text: toolCall ? '' : text,
    toolCall,
    tokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
  };
}

export async function listOllamaModels(timeoutMs = 2500): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as OllamaTagsResponse;
    return (data.models ?? [])
      .map((m) => m.name || m.model || '')
      .filter((name) => name.length > 0);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export async function detectOllamaModel(task: AiTaskKind = 'ask'): Promise<string | null> {
  const models = await listOllamaModels();
  return pickOllamaModel(models, task);
}

async function callOllamaTurn(params: {
  model: string;
  systemInstruction: string;
  input: string;
  messages?: ChatMessage[];
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
  onChunk?: (partialText: string) => void;
}): Promise<AiTurnResult> {
  const historyMessages =
    params.messages && params.messages.length > 0
      ? params.messages
      : [{ role: 'user' as const, content: params.input }];

  const shouldStream = Boolean(params.onChunk) && (!params.tools || params.tools.length === 0);
  // Our MLX LoRA fine-tuned `glance-agent` is trained to emit strict JSON tool objects
  // directly (not Ollama's generic Qwen `<tools>` template). Using `format: "json"` enforces
  // 100% valid JSON output without clobbering the fine-tuned system prompt.
  const isFineTunedJsonAgent =
    params.model.toLowerCase().startsWith('glance-agent') && Boolean(params.tools?.length);

  const body: Record<string, unknown> = {
    model: params.model,
    stream: shouldStream,
    keep_alive: '10m',
    messages: [
      ...(params.systemInstruction ? [{ role: 'system', content: params.systemInstruction }] : []),
      ...historyMessages,
    ],
    options: {
      num_predict: params.maxOutputTokens ?? 900,
    },
    ...(isFineTunedJsonAgent ? { format: 'json' } : {}),
  };

  if (params.tools && params.tools.length > 0 && !isFineTunedJsonAgent) {
    body.tools = params.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
      },
    }));
  }

  const controller = new AbortController();
  const timeoutMs = shouldStream ? 90_000 : 60_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as OllamaChatResponse;
    throw new Error(errJson.error || `Ollama HTTP ${res.status}`);
  }

  if (!shouldStream || !res.body) {
    const json = (await res.json()) as OllamaChatResponse;
    return parseOllamaChatResponse(json, params.model);
  }

  // Stream NDJSON tokens live to the Chat UI
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let tokens = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const clean = line.trim();
      if (!clean) continue;
      try {
        const chunk = JSON.parse(clean) as OllamaChatResponse & { done?: boolean };
        if (chunk.message?.content) {
          fullText += chunk.message.content;
          params.onChunk?.(fullText);
        }
        if (chunk.done) {
          tokens = (chunk.prompt_eval_count ?? 0) + (chunk.eval_count ?? 0);
        }
      } catch {
        // ignore partial JSON line
      }
    }
  }

  return {
    model: `ollama:${params.model}`,
    text: fullText.trim(),
    toolCall: null,
    tokens,
  };
}

/**
 * Pure parser for Interactions API responses (supports `steps` and `outputs` fields).
 */
export function parseInteractionResponse(data: InteractionApiResponse, model: string): AiTurnResult {
  const items = data.steps ?? data.outputs ?? [];
  const textParts: string[] = [];
  let toolCall: { name: string; args: Record<string, unknown> } | null = null;

  for (const step of items) {
    if (step.type === 'function_call' && step.name && !toolCall) {
      toolCall = { name: step.name, args: step.arguments ?? {} };
    } else if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part.type === 'text' && typeof part.text === 'string') {
          textParts.push(part.text);
        }
      }
    }
  }

  const tokens =
    data.usage?.total_tokens ??
    (data.usage?.total_input_tokens ?? 0) + (data.usage?.total_output_tokens ?? 0);

  return { model, text: textParts.join('\n').trim(), toolCall, tokens };
}

/**
 * Pure parser for `generateContent` fallback responses.
 */
export function parseGenerateContentResponse(data: GenerateContentResponse, model: string): AiTurnResult {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  let toolCall: { name: string; args: Record<string, unknown> } | null = null;

  for (const part of parts) {
    if (part.functionCall?.name && !toolCall) {
      toolCall = { name: part.functionCall.name, args: part.functionCall.args ?? {} };
    } else if (typeof part.text === 'string') {
      textParts.push(part.text);
    }
  }

  return {
    model,
    text: textParts.join('\n').trim(),
    toolCall,
    tokens: data.usageMetadata?.totalTokenCount ?? 0,
  };
}

/**
 * Pure helper: picks ordered candidate models from `/v1beta/models`.
 */
export function pickBestAvailableModel(modelNames: string[], task: AiTaskKind): string {
  const clean = modelNames.map((n) => n.replace(/^models\//, ''));
  const geminiOnly = clean.filter(
    (n) => n.startsWith('gemini-') && !/embedding|tts|image|vision|audio-only|robotics/i.test(n)
  );

  const preferences =
    task === 'ask' || task === 'summarize'
      ? [/flash-lite/i, /flash/i, /hydrogen/i, /pro/i]
      : task === 'research'
        ? [/neon/i, /carbon/i, /pro/i, /hydrogen/i, /flash/i]
        : [/hydrogen/i, /neon/i, /flash/i, /pro/i];

  for (const pattern of preferences) {
    const match = geminiOnly.find((n) => pattern.test(n));
    if (match) return match;
  }
  return geminiOnly[0] ?? clean[0] ?? MODEL_CHAIN_BY_TASK[task][0];
}

export async function listAvailableModels(apiKey: string): Promise<string[]> {
  const cached = discoveredModelsCache.get(apiKey);
  if (cached && cached.length > 0) return cached;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
  );
  const json = (await res.json()) as ModelsListResponse;
  if (!res.ok) {
    throw new Error(json.error?.message || `Failed to verify Gemini key (HTTP ${res.status})`);
  }

  const names = (json.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && m.name)
    .map((m) => m.name!.replace(/^models\//, ''));

  if (names.length === 0) {
    throw new Error('API key is valid, but no Gemini generateContent models were returned.');
  }
  discoveredModelsCache.set(apiKey, names);
  return names;
}

export async function verifyApiKey(apiKey: string): Promise<string> {
  discoveredModelsCache.delete(apiKey);
  const models = await listAvailableModels(apiKey);
  return pickBestAvailableModel(models, 'agent');
}

async function callGenerateContentForModel(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  parts: Array<Record<string, unknown>>;
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
}): Promise<{ ok: true; result: AiTurnResult } | { ok: false; status: number; message: string }> {
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: params.systemInstruction }] },
    contents: [{ role: 'user', parts: params.parts }],
    generationConfig: { maxOutputTokens: params.maxOutputTokens ?? 1024 },
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: params.tools.map((t) => {
          const props = (t.parameters as { properties?: Record<string, unknown> } | undefined)?.properties;
          const hasProps = props && Object.keys(props).length > 0;
          return hasProps
            ? { name: t.name, description: t.description, parameters: t.parameters }
            : { name: t.name, description: t.description };
        }),
      },
    ];
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify(body),
    }
  );

  const json = (await res.json()) as GenerateContentResponse;
  if (res.ok) {
    return { ok: true, result: parseGenerateContentResponse(json, params.model) };
  }
  return { ok: false, status: res.status, message: json.error?.message || `HTTP ${res.status}` };
}

async function callInteractionsModel(params: {
  apiKey: string;
  model: string;
  systemInstruction?: string;
  input: unknown;
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
  transcriptionConfig?: Record<string, unknown>;
}): Promise<{ ok: true; result: AiTurnResult } | { ok: false; status: number; message: string }> {
  const body: Record<string, unknown> = {
    model: params.model,
    store: false,
    input: params.input,
  };
  if (params.systemInstruction) body.system_instruction = params.systemInstruction;
  if (params.tools && params.tools.length > 0) body.tools = params.tools;
  if (params.transcriptionConfig) {
    body.generation_config = { transcription_config: params.transcriptionConfig };
  } else {
    body.generation_config = { max_output_tokens: params.maxOutputTokens ?? 1024 };
  }

  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify(body),
  });

  const json = (await res.json()) as InteractionApiResponse;
  if (res.ok) {
    return { ok: true, result: parseInteractionResponse(json, params.model) };
  }
  return { ok: false, status: res.status, message: json.error?.message || `HTTP ${res.status}` };
}

async function callCcrTurn(params: {
  systemInstruction: string;
  input: string;
  messages?: ChatMessage[];
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
}): Promise<AiTurnResult | null> {
  const historyMessages =
    params.messages && params.messages.length > 0
      ? params.messages
      : [{ role: 'user' as const, content: params.input }];

  const body: Record<string, unknown> = {
    model: 'default',
    max_tokens: params.maxOutputTokens ?? 1024,
    messages: [
      ...(params.systemInstruction ? [{ role: 'system', content: params.systemInstruction }] : []),
      ...historyMessages,
    ],
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
      },
    }));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${CCR_BASE_URL}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            function?: { name?: string; arguments?: string | Record<string, unknown> };
          }>;
        };
      }>;
      usage?: { total_tokens?: number };
    };
    const msg = json.choices?.[0]?.message;
    const text = (msg?.content ?? '').trim();
    const firstCall = msg?.tool_calls?.[0]?.function;
    let toolCall: { name: string; args: Record<string, unknown> } | null = null;
    if (firstCall?.name) {
      let args: Record<string, unknown> = {};
      if (typeof firstCall.arguments === 'string') {
        try {
          args = JSON.parse(firstCall.arguments) as Record<string, unknown>;
        } catch {
          args = {};
        }
      } else if (firstCall.arguments && typeof firstCall.arguments === 'object') {
        args = firstCall.arguments;
      }
      toolCall = { name: firstCall.name, args };
    } else {
      toolCall = parseToolCallFromText(text);
    }
    return {
      model: `ccr:${json.model || 'router'}`,
      text: toolCall ? '' : text,
      toolCall,
      tokens: json.usage?.total_tokens ?? 0,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function runGeminiTurn(params: {
  apiKey: string;
  provider?: AiProviderMode;
  task: AiTaskKind;
  systemInstruction: string;
  input: string;
  messages?: ChatMessage[];
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
  onChunk?: (partialText: string) => void;
}): Promise<AiTurnResult> {
  const provider = params.provider ?? 'auto';
  const tryLocal = async (): Promise<AiTurnResult | null> => {
    const installed = await listOllamaModels();
    const candidates: string[] = [];
    const remaining = [...installed];
    while (candidates.length < 3) {
      const next = pickOllamaModel(remaining, params.task);
      if (!next) break;
      candidates.push(next);
      const idx = remaining.indexOf(next);
      if (idx !== -1) remaining.splice(idx, 1);
    }
    let lastLocalErr: unknown = null;
    for (const localModel of candidates) {
      try {
        return await callOllamaTurn({
          model: localModel,
          systemInstruction: params.systemInstruction,
          input: params.input,
          messages: params.messages,
          tools: params.tools,
          maxOutputTokens: params.maxOutputTokens,
          onChunk: params.onChunk,
        });
      } catch (err) {
        lastLocalErr = err;
      }
    }
    if (lastLocalErr && candidates.length > 0) {
      throw lastLocalErr;
    }
    return null;
  };

  if (provider === 'ccr') {
    const ccrRes = await callCcrTurn(params);
    if (ccrRes) return ccrRes;
    throw new Error('CCR router at 127.0.0.1:3458 did not respond. Start ccr or switch AI Provider in Settings.');
  }

  if (provider === 'local' || !params.apiKey) {
    const localRes = await tryLocal();
    if (localRes) return localRes;
    if (provider === 'auto') {
      const ccrRes = await callCcrTurn(params);
      if (ccrRes) return ccrRes;
    }
    throw new Error(
      'Local Ollama is not running and no Gemini API key is active. Start Ollama for free local AI, or switch AI Provider in Settings.'
    );
  }

  const chain = getModelChainForTask(params.task);
  let lastError = 'Gemini request failed';

  try {
    // 1. Try each model in the orchestrated chain on Interactions API
    for (const model of chain) {
      const res = await callInteractionsModel({
        apiKey: params.apiKey,
        model,
        systemInstruction: params.systemInstruction,
        input: params.input,
        tools: params.tools,
        maxOutputTokens: params.maxOutputTokens,
      });
      if (res.ok) return res.result;
      lastError = `${model}: ${res.message}`;
      if (!isTransientCapacityError(res.status, res.message) && res.status !== 404 && res.status !== 400) {
        throw new Error(res.message);
      }
    }

    // 2. Fallback: try discovered models via generateContent
    const available = await listAvailableModels(params.apiKey);
    const preferred = pickBestAvailableModel(available, params.task);
    const gcCandidates = Array.from(
      new Set([preferred, ...chain, ...available.filter((m) => m.startsWith('gemini-')).slice(0, 4)])
    );

    for (const model of gcCandidates) {
      const res = await callGenerateContentForModel({
        apiKey: params.apiKey,
        model,
        systemInstruction: params.systemInstruction,
        parts: [{ text: params.input }],
        tools: params.tools,
        maxOutputTokens: params.maxOutputTokens,
      });
      if (res.ok) return res.result;
      lastError = `${model}: ${res.message}`;
      if (!isTransientCapacityError(res.status, res.message) && res.status !== 404 && res.status !== 400) {
        throw new Error(res.message);
      }
    }

    throw new Error(lastError);
  } catch (geminiErr) {
    if (provider === 'auto') {
      const localFallback = await tryLocal();
      if (localFallback) return localFallback;
    }
    throw geminiErr;
  }
}
