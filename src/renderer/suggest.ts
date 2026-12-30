interface SuggestionItem {
  kind: 'tab' | 'bookmark' | 'history' | 'search' | 'ai' | 'engine-once' | 'command';
  title: string;
  subtitle: string;
  value: string;
  tabId?: string;
  engine?: 'glance' | 'ai' | 'google' | 'brave' | 'duckduckgo';
}

interface SuggestBridge {
  pickSuggestion(item: SuggestionItem): Promise<void>;
  onSuggestUpdate(
    listener: (payload: { items: SuggestionItem[]; selectedIndex: number; query?: string }) => void
  ): () => void;
}

const bridge = (window as unknown as { glance: SuggestBridge }).glance;
const list = document.getElementById('list') as HTMLDivElement;
const onceBar = document.getElementById('once-bar') as HTMLDivElement;

let activeQuery = '';

onceBar.querySelectorAll<HTMLButtonElement>('[data-engine]').forEach((btn) => {
  const trigger = (event: Event) => {
    event.preventDefault();
    const engine = btn.dataset.engine as SuggestionItem['engine'];
    if (!engine || !activeQuery) return;
    void bridge.pickSuggestion({
      kind: 'engine-once',
      engine,
      title: activeQuery,
      subtitle: '',
      value: activeQuery,
    });
  };
  btn.addEventListener('mousedown', trigger);
});

bridge.onSuggestUpdate(({ items, selectedIndex, query }) => {
  activeQuery = (query ?? '').trim();
  list.replaceChildren();

  items.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `item ${item.kind}` + (idx === selectedIndex ? ' selected' : '');

    let leading: HTMLElement;
    if (item.kind === 'search') {
      const icon = document.createElement('span');
      icon.className = 'kind-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML =
        '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.5" /><path d="M10.4 10.4L13.5 13.5" /></svg>';
      leading = icon;
    } else if (item.kind === 'ai') {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '✦ AI';
      leading = badge;
    } else if (item.kind === 'command') {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '⌘';
      leading = badge;
    } else {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = item.kind;
      leading = badge;
    }

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = item.title;

    const sub = document.createElement('span');
    sub.className = 'subtitle';
    sub.textContent = item.subtitle;

    btn.append(leading, title, sub);
    let handled = false;
    const choose = (event: Event) => {
      event.preventDefault();
      if (handled) return;
      handled = true;
      void bridge.pickSuggestion(item);
    };
    btn.addEventListener('mousedown', choose);
    btn.addEventListener('click', choose);
    list.appendChild(btn);
  });

  const showOnce = Boolean(activeQuery);
  onceBar.classList.toggle('hidden', !showOnce);
  onceBar.classList.toggle('only', showOnce && items.length === 0);
});

export {};
