/**
 * Gemini API client with task-based model orchestration (`store: false` on Interactions),
 * automatic failover across healthy Gemini models on 429/503 capacity spikes,
 * and `v1beta/models/:generateContent` fallback with live model discovery.
 */

export type AiTaskKind = 'ask' | 'summarize' | 'agent' | 'research' | 'transcribe';

export const MODEL_CHAIN_BY_TASK: Record<AiTaskKind, string[]> = {
  ask: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'],
  summarize: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'],
  agent: ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.5-flash-lite', 'gemini-4-carbon'],
  research: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.5-flash-lite'],
  transcribe: ['gemini-transcribe-1', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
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
    task === 'ask' || task === 'summarize' || task === 'transcribe'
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

export async function runGeminiTurn(params: {
  apiKey: string;
  task: AiTaskKind;
  systemInstruction: string;
  input: string;
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
}): Promise<AiTurnResult> {
  if (!params.apiKey) {
    throw new Error('Missing Gemini API key. Open Key in the AI panel to add one.');
  }

  const chain = getModelChainForTask(params.task);
  let lastError = 'Gemini request failed';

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
  const gcCandidates = Array.from(new Set([preferred, ...chain, ...available.filter((m) => m.startsWith('gemini-')).slice(0, 4)]));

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
}

export async function transcribeAudioWav(params: {
  apiKey: string;
  wavBase64: string;
  languageHint?: string;
}): Promise<{ model: string; text: string; tokens: number }> {
  if (!params.apiKey) {
    throw new Error('Missing Gemini API key. Open Key in the AI panel to add one.');
  }

  const transcriptionConfig: Record<string, unknown> = { mode: 'smart' };
  if (params.languageHint) transcriptionConfig.language_codes = [params.languageHint];

  const chain = getModelChainForTask('transcribe');
  let lastError = 'Transcription failed';

  for (const model of chain) {
    const useTranscribeConfig = model.includes('transcribe');
    const res = await callInteractionsModel({
      apiKey: params.apiKey,
      model,
      systemInstruction: useTranscribeConfig
        ? undefined
        : 'Transcribe the spoken words accurately in plain text with punctuation. If silent, return empty string.',
      input: useTranscribeConfig
        ? [{ type: 'audio', data: params.wavBase64, mime_type: 'audio/wav' }]
        : [
            { type: 'text', text: 'Transcribe this audio clip verbatim.' },
            { type: 'audio', data: params.wavBase64, mime_type: 'audio/wav' },
          ],
      transcriptionConfig: useTranscribeConfig ? transcriptionConfig : undefined,
      maxOutputTokens: 300,
    });
    if (res.ok) return { model: res.result.model, text: res.result.text, tokens: res.result.tokens };
    lastError = `${model}: ${res.message}`;
    if (!isTransientCapacityError(res.status, res.message) && res.status !== 404 && res.status !== 400) {
      throw new Error(res.message);
    }
  }

  const available = await listAvailableModels(params.apiKey);
  const fallbackModel = pickBestAvailableModel(available, 'transcribe');
  const gc = await callGenerateContentForModel({
    apiKey: params.apiKey,
    model: fallbackModel,
    systemInstruction:
      'Transcribe the spoken words accurately in plain text with punctuation. If silent, return empty string.',
    parts: [{ inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } }],
    maxOutputTokens: 300,
  });
  if (gc.ok) return { model: gc.result.model, text: gc.result.text, tokens: gc.result.tokens };

  throw new Error(lastError || gc.message);
}
