/**
 * Shared state types passed from main -> preload -> renderer.
 * Keeping these in `src/shared` guarantees type safety across all 3 processes.
 */

export type TabMode = 'normal' | 'private' | 'agent';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  mode: TabMode;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
}

export interface BrowserState {
  tabs: TabInfo[];
  activeTabId: string | null;
}
