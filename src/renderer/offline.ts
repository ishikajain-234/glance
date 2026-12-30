import { mountGame } from './runner-ui.js';

const params = new URLSearchParams(location.search);
const url = params.get('url') ?? '';
const code = params.get('code') ?? '';
const desc = params.get('desc') ?? '';
const isHttp = /^https?:\/\//i.test(url);
const offline = !navigator.onLine || code === '-106' || /INTERNET_DISCONNECTED/i.test(desc);

const $ = (id: string) => document.getElementById(id)!;

$('url').textContent = url;
if (!offline) {
  $('title').textContent = "This site can't be reached";
  $('desc').textContent = desc ? `Error: ${desc}${code ? ` (${code})` : ''}` : 'The server did not respond.';
  document.title = "Can't reach site — Glance";
}

const retry = $('retry') as HTMLButtonElement;
retry.disabled = !isHttp;
retry.addEventListener('click', () => {
  if (isHttp) location.href = url;
});

const play = $('play');
play.addEventListener('click', () => {
  const game = $('game');
  game.hidden = false;
  play.hidden = true;
  document.querySelector('.off')?.classList.add('is-playing');
  mountGame(game, { compact: true });
});

window.addEventListener('online', () => {
  $('toast').hidden = false;
  setTimeout(() => {
    if (isHttp) location.href = url;
    else location.reload();
  }, 1200);
});
