/**
 * Shared state types passed from main -> preload -> renderer.
 */

import type { SearchEngine } from './url';

export type TabMode = 'normal' | 'private' | 'agent';
export type AiProviderMode = 'local' | 'auto' | 'gemini';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  favicon: string | null;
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

export interface DownloadItemInfo {
  id: string;
  filename: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
}

export interface FindState {
  active: boolean;
  matches: number;
  activeMatch: number;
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

export interface AgentRunState {
  id: string;
  status: AgentStatus;
  tabId: string;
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

export interface BookmarkEntry {
  url: string;
  title: string;
  addedAt: number;
}

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

export interface AgentDashboardState {
  runs: AgentRunState[];
  selectedRunId: string | null;
}

export interface CliEvent {
  time: number;
  tool: string;
  tabId: string;
  summary: string;
  status: 'done' | 'error';
}

export interface CliBridgeStatus {
  port: number | null;
  paused: boolean;
  totalCalls: number;
  activeTabId: string | null;
  recentEvents: CliEvent[];
}

export interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  searchEngine: SearchEngine;
  aiProvider: AiProviderMode;
  shieldEnabled: boolean;
  activeSiteAllowed: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  localAiModel: string | null;
  bookmarks: BookmarkEntry[];
  history: HistoryEntry[];
  downloads: DownloadItemInfo[];
  find: FindState;
  mcpPort: number | null;
  cli: CliBridgeStatus;
  resources: ResourceSummary;
  agents: AgentDashboardState;
}
