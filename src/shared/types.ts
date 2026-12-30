/**
 * Shared state types passed from main -> preload -> renderer.
 */

import type { SearchEngine } from './url';

export type TabMode = 'normal' | 'private' | 'agent';
export type TabContainer = 'default' | 'work' | 'shopping' | 'research';
export type AiProviderMode = 'local' | 'ccr' | 'auto' | 'gemini';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  favicon: string | null;
  mode: TabMode;
  container: TabContainer;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  isSleeping: boolean;
  isPinned: boolean;
  isMuted: boolean;
  isAudible: boolean;
  isSplit: boolean;
  zoomFactor: number;
  blockedCount: number;
  blockedDomains: string[];
  popupsBlocked: number;
  permissionsBlocked: string[];
  securityState: 'https' | 'http' | 'internal';
  certError: string | null;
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
  isRisky?: boolean;
}

export interface SeoCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface SeoReport {
  url: string;
  score: number;
  title: string;
  description: string;
  canonical: string;
  robots: string;
  h1Count: number;
  h2Count: number;
  h3Count: number;
  totalImages: number;
  missingAltImages: number;
  internalLinks: number;
  externalLinks: number;
  wordCount: number;
  hasViewport: boolean;
  lang: string;
  ogComplete: boolean;
  hasTwitterCard: boolean;
  structuredDataTypes: string[];
  checks: SeoCheckItem[];
}

export interface VoiceStatus {
  isSpeaking: boolean;
  whisperAvailable: boolean;
  captionsOn: boolean;
  lastCaption: string;
  lastResponse: string;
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

export interface ResearchNote {
  id: string;
  title: string;
  content: string;
  sourceUrl: string;
  createdAt: number;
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
  status: 'done' | 'error' | 'blocked' | 'denied' | 'approved';
}

export interface CliPendingApproval {
  id: string;
  tool: string;
  tabId: string;
  reason: string;
  createdAt: number;
}

export interface CliSecurityPolicyState {
  allowLocalhost: boolean;
  allowedDomains: string[];
  requireApprovalOnRisky: boolean;
  maxAgentTabs: number;
  maxCallsPerMinute: number;
}

export interface CliBridgeStatus {
  port: number | null;
  paused: boolean;
  totalCalls: number;
  blockedCalls: number;
  activeTabId: string | null;
  pendingApproval: CliPendingApproval | null;
  policy: CliSecurityPolicyState;
  auditLogPath: string;
  recentEvents: CliEvent[];
}

export interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
  splitTabId: string | null;
  searchEngine: SearchEngine;
  smartAiSearch: boolean;
  aiProvider: AiProviderMode;
  shieldEnabled: boolean;
  lowDataMode: boolean;
  fingerprintShield: boolean;
  proxyRule: string;
  activeSiteAllowed: boolean;
  totalBlocked: number;
  hasApiKey: boolean;
  localAiModel: string | null;
  bookmarks: BookmarkEntry[];
  history: HistoryEntry[];
  notes: ResearchNote[];
  downloads: DownloadItemInfo[];
  find: FindState;
  mcpPort: number | null;
  cli: CliBridgeStatus;
  voice: VoiceStatus;
  resources: ResourceSummary;
  agents: AgentDashboardState;
}
