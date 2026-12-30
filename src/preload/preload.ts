import { contextBridge, ipcRenderer } from 'electron';
import type { AiProviderMode, BrowserState, ConsentPreview, ResearchAnswer, SeoReport, TabContainer, TabMode } from '../shared/types';
import type { SearchEngine } from '../shared/url';

contextBridge.exposeInMainWorld('glance', {
  createTab: (mode: TabMode = 'normal', url?: string, container: TabContainer = 'default'): Promise<string> =>
    ipcRenderer.invoke('tabs:create', { mode, url, container }),
  activateTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:activate', id),
  closeTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:close', id),
  pinTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:pin', id),
  muteTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:mute', id),
  duplicateTab: (id: string): Promise<string> => ipcRenderer.invoke('tabs:duplicate', id),
  showTabContextMenu: (id: string): Promise<void> => ipcRenderer.invoke('tabs:context-menu', id),
  setSplitTab: (id: string | null): Promise<void> => ipcRenderer.invoke('tabs:split', id),
  savePageOffline: (): Promise<string> => ipcRenderer.invoke('page:save-offline'),
  printPage: (): Promise<void> => ipcRenderer.invoke('page:print'),
  toggleReaderMode: (): Promise<boolean> => ipcRenderer.invoke('page:reader-mode'),
  showSiteInfoMenu: (): Promise<void> => ipcRenderer.invoke('site:info-menu'),
  showNewTabMenu: (): Promise<void> => ipcRenderer.invoke('ui:show-new-tab-menu'),
  showToolsMenu: (): Promise<void> => ipcRenderer.invoke('ui:show-tools-menu'),
  reopenTab: (): Promise<void> => ipcRenderer.invoke('tabs:reopen'),
  navigate: (input: string): Promise<void> => ipcRenderer.invoke('nav:go', input),
  searchWeb: (query: string): Promise<void> => ipcRenderer.invoke('nav:search-web', query),
  setSmartAiSearch: (enabled: boolean): Promise<void> => ipcRenderer.invoke('nav:set-smart-ai', enabled),
  back: (): Promise<void> => ipcRenderer.invoke('nav:back'),
  forward: (): Promise<void> => ipcRenderer.invoke('nav:forward'),
  reload: (): Promise<void> => ipcRenderer.invoke('nav:reload'),
  stop: (): Promise<void> => ipcRenderer.invoke('nav:stop'),
  resetZoom: (): Promise<void> => ipcRenderer.invoke('nav:zoom-reset'),
  setSearchEngine: (engine: SearchEngine): Promise<void> =>
    ipcRenderer.invoke('nav:set-engine', engine),
  findInPage: (query: string, forward = true, findNext = false): Promise<void> =>
    ipcRenderer.invoke('page:find', { query, forward, findNext }),
  stopFind: (): Promise<void> => ipcRenderer.invoke('page:stop-find'),
  showInFinder: (savePath: string): Promise<void> => ipcRenderer.invoke('downloads:show', savePath),
  toggleShield: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-shield'),
  toggleLowDataMode: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-low-data'),
  toggleSiteShield: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-site'),
  clearSiteData: (): Promise<string> => ipcRenderer.invoke('privacy:clear-site-data'),
  toggleFingerprintShield: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-fingerprint'),
  setProxyRule: (rule: string): Promise<{ rule: string; label: string }> =>
    ipcRenderer.invoke('privacy:set-proxy', rule),
  analyzeSeo: (): Promise<SeoReport> => ipcRenderer.invoke('seo:analyze'),
  suggestSeo: (report: SeoReport): Promise<{ model: string; text: string }> =>
    ipcRenderer.invoke('seo:suggest', report),
  voiceCommand: (transcript: string, speak = true): Promise<{ reply: string; openPane?: string }> =>
    ipcRenderer.invoke('voice:run', { transcript, speak }),
  voiceSpeak: (text: string): Promise<void> => ipcRenderer.invoke('voice:speak', text),
  voiceStop: (): Promise<void> => ipcRenderer.invoke('voice:stop'),
  voiceTranscribeWav: (wavBytes: Uint8Array): Promise<string> =>
    ipcRenderer.invoke('voice:transcribe', wavBytes),
  setCaptionsEnabled: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('voice:set-captions', enabled),
  summarizeCaptions: (): Promise<string> => ipcRenderer.invoke('voice:summarize-captions'),
  toggleBookmark: (): Promise<void> => ipcRenderer.invoke('library:toggle-bookmark'),
  removeBookmark: (url: string): Promise<void> => ipcRenderer.invoke('library:remove-bookmark', url),
  removeHistoryItem: (url: string): Promise<void> => ipcRenderer.invoke('library:remove-history', url),
  clearHistory: (): Promise<void> => ipcRenderer.invoke('library:clear-history'),
  addNote: (title: string, content: string, sourceUrl: string): Promise<unknown> =>
    ipcRenderer.invoke('notes:add', { title, content, sourceUrl }),
  deleteNote: (id: string): Promise<void> => ipcRenderer.invoke('notes:delete', id),
  setSleepMinutes: (minutes: number): Promise<void> =>
    ipcRenderer.invoke('resources:set-sleep', minutes),
  setPanelOpen: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:set-panel', open),
  setFindOpen: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:set-find', open),
  saveApiKey: (apiKey: string, persist: boolean): Promise<{ ok: boolean; model: string | null }> =>
    ipcRenderer.invoke('settings:set-api-key', { apiKey, persist }),
  setAiProvider: (mode: AiProviderMode): Promise<void> =>
    ipcRenderer.invoke('settings:set-ai-provider', mode),
  previewPage: (): Promise<ConsentPreview> => ipcRenderer.invoke('ai:preview'),
  askPage: (
    question: string | null,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>,
    includePage?: boolean
  ): Promise<ResearchAnswer> => ipcRenderer.invoke('ai:ask', { question, history, includePage }),
  researchTabs: (tabIds: string[], question: string): Promise<ResearchAnswer> =>
    ipcRenderer.invoke('ai:research', { tabIds, question }),
  updateSuggest: (query: string, rect: { x: number; y: number; width: number }): Promise<void> =>
    ipcRenderer.invoke('suggest:update', { query, rect }),
  moveSuggest: (delta: number): Promise<void> => ipcRenderer.invoke('suggest:move', delta),
  confirmSuggest: (): Promise<boolean> => ipcRenderer.invoke('suggest:confirm'),
  hideSuggest: (): Promise<void> => ipcRenderer.invoke('suggest:hide'),
  pickSuggestion: (item: unknown): Promise<void> => ipcRenderer.invoke('suggest:pick', item),
  onSuggestUpdate: (listener: (payload: unknown) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on('suggest:updated', handler);
    return () => ipcRenderer.removeListener('suggest:updated', handler);
  },
  agentStart: (goal: string, startUrl?: string): Promise<string> =>
    ipcRenderer.invoke('agent:start', { goal, startUrl }),
  agentSelect: (runId: string): Promise<void> => ipcRenderer.invoke('agent:select', runId),
  agentPause: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:pause', runId),
  agentResume: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:resume', runId),
  agentStop: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:stop', runId),
  agentApprove: (allowed: boolean, runId?: string): Promise<void> =>
    ipcRenderer.invoke('agent:approve', { allowed, runId }),
  setCliPaused: (paused: boolean): Promise<void> =>
    ipcRenderer.invoke('cli:set-paused', paused),
  approveCliAction: (allowed: boolean, id?: string): Promise<boolean> =>
    ipcRenderer.invoke('cli:approve', { allowed, id }),
  rotateCliToken: (): Promise<void> => ipcRenderer.invoke('cli:rotate-token'),
  updateCliPolicy: (patch: {
    allowLocalhost?: boolean;
    allowedDomainsText?: string;
    requireApprovalOnRisky?: boolean;
  }): Promise<void> => ipcRenderer.invoke('cli:update-policy', patch),
  getState: (): Promise<BrowserState> => ipcRenderer.invoke('tabs:state'),
  onStateChange: (listener: (state: BrowserState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: BrowserState) => listener(state);
    ipcRenderer.on('tabs:updated', handler);
    return () => ipcRenderer.removeListener('tabs:updated', handler);
  },
  onFocusAddressBar: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:focus-url', handler);
    return () => ipcRenderer.removeListener('ui:focus-url', handler);
  },
  onOpenPalette: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:open-palette', handler);
    return () => ipcRenderer.removeListener('ui:open-palette', handler);
  },
  onTogglePanel: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:toggle-panel', handler);
    return () => ipcRenderer.removeListener('ui:toggle-panel', handler);
  },
  onOpenFind: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:open-find', handler);
    return () => ipcRenderer.removeListener('ui:open-find', handler);
  },
  onOpenHistory: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:open-history', handler);
    return () => ipcRenderer.removeListener('ui:open-history', handler);
  },
  onOpenPane: (listener: (pane: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, pane: string) => listener(pane);
    ipcRenderer.on('ui:open-pane', handler);
    return () => ipcRenderer.removeListener('ui:open-pane', handler);
  },
  onAskQuestion: (listener: (question: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, question: string) => listener(question);
    ipcRenderer.on('ui:ask-question', handler);
    return () => ipcRenderer.removeListener('ui:ask-question', handler);
  },
  onAiStream: (listener: (partialText: string) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, text: string) => listener(text);
    ipcRenderer.on('ai:stream', handler);
    return () => ipcRenderer.removeListener('ai:stream', handler);
  },
});
