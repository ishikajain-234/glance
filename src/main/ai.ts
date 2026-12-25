/**
 * Plain `fetch` client for the Gemini Interactions REST API (`store: false`),
 * plus task-based model orchestration so Glance picks the right model per job.
 */

export type AiTaskKind = 'ask' | 'summarize' | 'agent' | 'research' | 'transcribe';

export const MODEL_BY_TASK: Record<AiTaskKind, string> = {
  ask: 'gemini-3.5-flash-lite',     // fast & low-cost for single-page Q&A
  summarize: 'gemini-3.5-flash-lite', // fast & low-cost for page summaries
  agent: 'gemini-4-hydrogen',       // balanced tool-calling & reasoning for browser actions
  research: 'gemini-4-neon',        // frontier synthesis across multiple tabs
  transcribe: 'gemini-transcribe-1',  // dedicated STT (v1beta) with smart formatting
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
  error?: { message?: string };
}

/**
 * Pure parser for Interactions API responses (supports `steps` and `usage` fields).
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

  return {
    model,
    text: textParts.join('\n').trim(),
    toolCall,
    tokens,
  };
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
    throw new Error('Missing Gemini API key. Open Privacy / Settings in the AI panel to add one.');
  }

  const model = selectModelForTask(params.task);
  const body: Record<string, unknown> = {
    model,
    store: false, // Privacy: do not retain browser contents or prompts server-side
    system_instruction: params.systemInstruction,
    input: params.input,
    generation_config: {
      max_output_tokens: params.maxOutputTokens ?? 1024,
    },
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
  }

  const response = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify(body),
  });

  const json = (await response.json()) as InteractionApiResponse;
  if (!response.ok) {
    throw new Error(json.error?.message || `Gemini API HTTP ${response.status}`);
  }

  return parseInteractionResponse(json, model);
}

/**
 * Transcribes a compact 16kHz mono WAV clip using `gemini-transcribe-1` (`v1beta`).
 * Uses `store: false` and `mode: "smart"` for clean, disfluency-free captions.
 */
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
      input: [
        {
          type: 'audio',
          data: params.wavBase64,
          mime_type: 'audio/wav',
        },
      ],
      generation_config: {
        transcription_config: transcriptionConfig,
      },
    }),
  });

  const json = (await response.json()) as InteractionApiResponse;
  if (!response.ok) {
    throw new Error(json.error?.message || `Gemini Transcribe HTTP ${response.status}`);
  }

  const parsed = parseInteractionResponse(json, model);
  return { model, text: parsed.text, tokens: parsed.tokens };
}
