/**
 * Shared state types passed from main -> preload -> renderer.
 * Keeping these in `src/shared` guarantees type safety across all 3 processes.
 */

import type { SearchEngine } from './url';

export type TabMode = 'normal' | 'private' | 'agent';
export type WorkspaceName = 'Work' | 'Study' | 'Personal';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  workspace: WorkspaceName;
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

export interface AgentDashboardState {
  runs: AgentRunState[];
  selectedRunId: string | null;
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

export interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  activeWorkspace: WorkspaceName | 'All';
  searchEngine: SearchEngine;
  shieldEnabled: boolean;
  activeSiteAllowed: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  bookmarks: BookmarkEntry[];
  history: HistoryEntry[];
  mcpPort: number | null;
  resources: ResourceSummary;
  agents: AgentDashboardState;
}
