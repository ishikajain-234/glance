interface NavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
}

interface GlanceBridge {
  navigate(input: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  getState(): Promise<NavState>;
  onStateChange(listener: (state: NavState) => void): () => void;
}

declare global {
  interface Window {
    glance: GlanceBridge;
  }
}

const backBtn = document.getElementById('back-btn') as HTMLButtonElement;
const fwdBtn = document.getElementById('fwd-btn') as HTMLButtonElement;
const reloadBtn = document.getElementById('reload-btn') as HTMLButtonElement;
const urlForm = document.getElementById('url-form') as HTMLFormElement;
const urlInput = document.getElementById('url-input') as HTMLInputElement;

function render(state: NavState): void {
  backBtn.disabled = !state.canGoBack;
  fwdBtn.disabled = !state.canGoForward;
  reloadBtn.textContent = state.isLoading ? '…' : '⟳';
  if (document.activeElement !== urlInput) {
    urlInput.value = state.url;
  }
  document.title = state.title ? `${state.title} — Glance` : 'Glance';
}

urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void window.glance.navigate(urlInput.value);
  urlInput.blur();
});

backBtn.addEventListener('click', () => void window.glance.back());
fwdBtn.addEventListener('click', () => void window.glance.forward());
reloadBtn.addEventListener('click', () => void window.glance.reload());

window.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    urlInput.focus();
    urlInput.select();
  }
});

window.glance.onStateChange(render);
void window.glance.getState().then(render);

export {};
