/**
 * Shared state types passed from main -> preload -> renderer.
 * Keeping these in `src/shared` guarantees type safety across all 3 processes.
 */

import type { SearchEngine } from './url';

export type TabMode = 'normal' | 'private' | 'agent';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  isSleeping: boolean;
  blockedCount: number;
  loadMs: number | null;
}

export interface ResourceSummary {
  totalRamMb: number;
  savedRamMb: number;
  sleepingCount: number;
  sleepMinutes: number;
}

export interface ConsentPreview {
  title: string;
  url: string;
  estimatedTokens: number;
  redactedCount: number;
  injectionWarning: string | null;
  snippet: string;
}

export interface ResearchAnswer {
  model: string;
  answer: string;
  tokens: number;
  redactedCount: number;
  injectionWarning: string | null;
  sources: Array<{ index: number; tabId: string; title: string }>;
}

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'awaiting_human'
  | 'done'
  | 'stopped'
  | 'error';

export interface AgentState {
  status: AgentStatus;
  tabId: string | null;
  goal: string;
  step: number;
  maxSteps: number;
  tokens: number;
  model: string;
  logs: string[];
  pendingApproval: string | null;
  handoffReason: string | null;
  finalAnswer: string | null;
}

export interface TranscribeResult {
  model: string;
  text: string;
  tokens: number;
}

export interface VoiceCommandResult {
  transcript: string;
  route: string;
  reply: string;
  tokens: number;
}

export interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  searchEngine: SearchEngine;
  shieldEnabled: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  resources: ResourceSummary;
  agent: AgentState;
}
