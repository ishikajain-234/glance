import { contextBridge, ipcRenderer } from 'electron';

export interface NavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
}

/**
 * Exposes a minimal, strictly typed API to the UI shell via contextBridge.
 * Web pages never receive this preload script.
 */
contextBridge.exposeInMainWorld('glance', {
  navigate: (input: string): Promise<void> => ipcRenderer.invoke('nav:go', input),
  back: (): Promise<void> => ipcRenderer.invoke('nav:back'),
  forward: (): Promise<void> => ipcRenderer.invoke('nav:forward'),
  reload: (): Promise<void> => ipcRenderer.invoke('nav:reload'),
  getState: (): Promise<NavState> => ipcRenderer.invoke('nav:state'),
  onStateChange: (listener: (state: NavState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: NavState) => listener(state);
    ipcRenderer.on('nav:updated', handler);
    return () => ipcRenderer.removeListener('nav:updated', handler);
  },
});
