interface SuggestionItem {
  kind: 'tab' | 'bookmark' | 'history' | 'search';
  title: string;
  subtitle: string;
  value: string;
  tabId?: string;
}

interface SuggestBridge {
  pickSuggestion(item: SuggestionItem): Promise<void>;
  onSuggestUpdate(
    listener: (payload: { items: SuggestionItem[]; selectedIndex: number }) => void
  ): () => void;
}

const bridge = (window as unknown as { glance: SuggestBridge }).glance;
const list = document.getElementById('list') as HTMLDivElement;

bridge.onSuggestUpdate(({ items, selectedIndex }) => {
  list.replaceChildren();
  items.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `item ${item.kind}` + (idx === selectedIndex ? ' selected' : '');

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = item.kind;

    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = item.title;

    const sub = document.createElement('span');
    sub.className = 'subtitle';
    sub.textContent = item.subtitle;

    btn.append(badge, title, sub);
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
});

export {};
