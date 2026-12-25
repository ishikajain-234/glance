/**
 * Gemini API client with task-based model orchestration (`store: false` on Interactions)
 * AND automatic fallback to `v1beta/models/:generateContent` with live model discovery,
 * so any valid Gemini API key works regardless of which model tier it has access to.
 */

export type AiTaskKind = 'ask' | 'summarize' | 'agent' | 'research' | 'transcribe';

export const MODEL_BY_TASK: Record<AiTaskKind, string> = {
  ask: 'gemini-3.5-flash-lite',
  summarize: 'gemini-3.5-flash-lite',
  agent: 'gemini-4-hydrogen',
  research: 'gemini-4-neon',
  transcribe: 'gemini-transcribe-1',
};

export function selectModelForTask(task: AiTaskKind): string {
  return MODEL_BY_TASK[task];
}

export interface ToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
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
 * Pure helper: picks the best available Gemini `generateContent` model from `/v1beta/models`.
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
  return geminiOnly[0] ?? clean[0] ?? MODEL_BY_TASK[task];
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

async function callGenerateContentFallback(params: {
  apiKey: string;
  task: AiTaskKind;
  systemInstruction: string;
  parts: Array<Record<string, unknown>>;
  tools?: ToolDeclaration[];
  maxOutputTokens?: number;
}): Promise<AiTurnResult> {
  const available = await listAvailableModels(params.apiKey);
  const model = pickBestAvailableModel(available, params.task);

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: params.systemInstruction }] },
    contents: [{ role: 'user', parts: params.parts }],
    generationConfig: { maxOutputTokens: params.maxOutputTokens ?? 1024 },
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: params.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      },
    ];
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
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
  if (!res.ok) {
    throw new Error(json.error?.message || `Gemini generateContent HTTP ${res.status}`);
  }
  return parseGenerateContentResponse(json, model);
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

  const model = selectModelForTask(params.task);
  const body: Record<string, unknown> = {
    model,
    store: false,
    system_instruction: params.systemInstruction,
    input: params.input,
    generation_config: {
      max_output_tokens: params.maxOutputTokens ?? 1024,
    },
  };
  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
  }

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify(body),
  });

  const json = (await response.json()) as InteractionApiResponse;
  if (response.ok) {
    return parseInteractionResponse(json, model);
  }

  // Fallback for API keys/regions where Interactions or Gemini-4 IDs aren't enabled yet
  if (response.status === 404 || response.status === 400) {
    return callGenerateContentFallback({
      apiKey: params.apiKey,
      task: params.task,
      systemInstruction: params.systemInstruction,
      parts: [{ text: params.input }],
      tools: params.tools,
      maxOutputTokens: params.maxOutputTokens,
    });
  }

  throw new Error(json.error?.message || `Gemini API HTTP ${response.status}`);
}

export async function transcribeAudioWav(params: {
  apiKey: string;
  wavBase64: string;
  languageHint?: string;
}): Promise<{ model: string; text: string; tokens: number }> {
  if (!params.apiKey) {
    throw new Error('Missing Gemini API key. Open Key in the AI panel to add one.');
  }

  const model = selectModelForTask('transcribe');
  const transcriptionConfig: Record<string, unknown> = { mode: 'smart' };
  if (params.languageHint) {
    transcriptionConfig.language_codes = [params.languageHint];
  }

  const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify({
      model,
      store: false,
      input: [{ type: 'audio', data: params.wavBase64, mime_type: 'audio/wav' }],
      generation_config: { transcription_config: transcriptionConfig },
    }),
  });

  const json = (await response.json()) as InteractionApiResponse;
  if (response.ok) {
    const parsed = parseInteractionResponse(json, model);
    return { model, text: parsed.text, tokens: parsed.tokens };
  }

  if (response.status === 404 || response.status === 400) {
    const fallback = await callGenerateContentFallback({
      apiKey: params.apiKey,
      task: 'transcribe',
      systemInstruction:
        'Transcribe the spoken words accurately in plain text with punctuation. If there is no speech, return an empty string.',
      parts: [{ inlineData: { mimeType: 'audio/wav', data: params.wavBase64 } }],
      maxOutputTokens: 300,
    });
    return { model: fallback.model, text: fallback.text, tokens: fallback.tokens };
  }

  throw new Error(json.error?.message || `Gemini Transcribe HTTP ${response.status}`);
}
