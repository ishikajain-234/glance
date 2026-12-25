import { contextBridge, ipcRenderer } from 'electron';
import type {
  BrowserState,
  ConsentPreview,
  ResearchAnswer,
  TabMode,
  TranscribeResult,
  VoiceCommandResult,
  WorkspaceName,
} from '../shared/types';
import type { SearchEngine } from '../shared/url';

/**
 * Exposes a minimal, strictly typed API to the UI shell via contextBridge.
 * Web pages never receive this preload script.
 */
contextBridge.exposeInMainWorld('glance', {
  createTab: (mode: TabMode = 'normal', url?: string): Promise<string> =>
    ipcRenderer.invoke('tabs:create', { mode, url }),
  activateTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:activate', id),
  closeTab: (id: string): Promise<void> => ipcRenderer.invoke('tabs:close', id),
  navigate: (input: string): Promise<void> => ipcRenderer.invoke('nav:go', input),
  back: (): Promise<void> => ipcRenderer.invoke('nav:back'),
  forward: (): Promise<void> => ipcRenderer.invoke('nav:forward'),
  reload: (): Promise<void> => ipcRenderer.invoke('nav:reload'),
  setSearchEngine: (engine: SearchEngine): Promise<void> =>
    ipcRenderer.invoke('nav:set-engine', engine),
  toggleShield: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-shield'),
  toggleSiteShield: (): Promise<void> => ipcRenderer.invoke('privacy:toggle-site'),
  setWorkspace: (workspace: WorkspaceName | 'All'): Promise<void> =>
    ipcRenderer.invoke('tabs:set-workspace', workspace),
  toggleBookmark: (): Promise<void> => ipcRenderer.invoke('library:toggle-bookmark'),
  clearHistory: (): Promise<void> => ipcRenderer.invoke('library:clear-history'),
  setSleepMinutes: (minutes: number): Promise<void> =>
    ipcRenderer.invoke('resources:set-sleep', minutes),
  setSidebarOpen: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:set-sidebar', open),
  setPanelOpen: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:set-panel', open),
  setCaptionsOpen: (open: boolean): Promise<void> => ipcRenderer.invoke('ui:set-captions', open),
  saveApiKey: (apiKey: string, persist: boolean): Promise<{ ok: boolean; model: string | null }> =>
    ipcRenderer.invoke('settings:set-api-key', { apiKey, persist }),
  previewPage: (): Promise<ConsentPreview> => ipcRenderer.invoke('ai:preview'),
  askPage: (question: string | null): Promise<ResearchAnswer> =>
    ipcRenderer.invoke('ai:ask', question),
  researchTabs: (tabIds: string[], question: string): Promise<ResearchAnswer> =>
    ipcRenderer.invoke('ai:research', { tabIds, question }),
  transcribeAudio: (wavBase64: string): Promise<TranscribeResult> =>
    ipcRenderer.invoke('ai:transcribe', wavBase64),
  summarizeTranscript: (transcript: string): Promise<ResearchAnswer> =>
    ipcRenderer.invoke('ai:summarize-transcript', transcript),
  runVoiceCommand: (wavBase64: string): Promise<VoiceCommandResult> =>
    ipcRenderer.invoke('voice:command', wavBase64),
  agentStart: (goal: string, startUrl?: string): Promise<string> =>
    ipcRenderer.invoke('agent:start', { goal, startUrl }),
  agentSelect: (runId: string): Promise<void> => ipcRenderer.invoke('agent:select', runId),
  agentPause: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:pause', runId),
  agentResume: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:resume', runId),
  agentStop: (runId?: string): Promise<void> => ipcRenderer.invoke('agent:stop', runId),
  agentApprove: (allowed: boolean, runId?: string): Promise<void> =>
    ipcRenderer.invoke('agent:approve', { allowed, runId }),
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
  onTogglePanel: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:toggle-panel', handler);
    return () => ipcRenderer.removeListener('ui:toggle-panel', handler);
  },
  onToggleSidebar: (listener: () => void): (() => void) => {
    const handler = () => listener();
    ipcRenderer.on('ui:toggle-sidebar', handler);
    return () => ipcRenderer.removeListener('ui:toggle-sidebar', handler);
  },
});
