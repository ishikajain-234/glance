import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOmnibarInput, externalSearchUrl, isQuestionQuery } from '../src/shared/url';
import { formatDisplayUrl, parseDdgHtml, parseDdgLite, parseWikiSearch, unwrapResultUrl } from '../src/main/search';

test('classifyOmnibarInput separates URLs, natural questions, and keyword searches', () => {
  assert.deepEqual(classifyOmnibarInput('https://github.com/openai'), {
    kind: 'url',
    url: 'https://github.com/openai',
  });
  assert.deepEqual(classifyOmnibarInput('localhost:3000/api'), {
    kind: 'url',
    url: 'http://localhost:3000/api',
  });
  assert.deepEqual(classifyOmnibarInput('wikipedia.org'), {
    kind: 'url',
    url: 'https://wikipedia.org',
  });
  // Unsafe schemes are never classified as navigable URLs
  assert.deepEqual(classifyOmnibarInput('javascript:alert(1)'), {
    kind: 'search',
    query: 'javascript:alert(1)',
  });

  // Questions route to AI
  assert.deepEqual(classifyOmnibarInput('how does tls handshake work'), {
    kind: 'question',
    query: 'how does tls handshake work',
  });
  assert.deepEqual(classifyOmnibarInput('rust vs go?'), {
    kind: 'question',
    query: 'rust vs go?',
  });
  assert.deepEqual(classifyOmnibarInput('@ai explain monads simply'), {
    kind: 'question',
    query: 'explain monads simply',
  });
  assert.deepEqual(classifyOmnibarInput('? capital of japan'), {
    kind: 'question',
    query: 'capital of japan',
  });

  // Short keywords stay normal Glance searches
  assert.deepEqual(classifyOmnibarInput('electron browser'), {
    kind: 'search',
    query: 'electron browser',
  });
  assert.deepEqual(classifyOmnibarInput('weather tokyo'), {
    kind: 'search',
    query: 'weather tokyo',
  });
  assert.equal(isQuestionQuery('how to'), false);
  assert.equal(isQuestionQuery('explain how websockets work'), true);
});

test('externalSearchUrl builds one-shot URLs for each external engine', () => {
  assert.equal(externalSearchUrl('hello world', 'google'), 'https://www.google.com/search?q=hello%20world');
  assert.equal(externalSearchUrl('hello world', 'brave'), 'https://search.brave.com/search?q=hello%20world');
  assert.equal(externalSearchUrl('hello world', 'duckduckgo'), 'https://duckduckgo.com/?q=hello%20world');
});

test('unwrapResultUrl unwraps DDG uddg redirects and blocks ads or unsafe schemes', () => {
  assert.equal(
    unwrapResultUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&rut=abc'),
    'https://example.com/docs'
  );
  assert.equal(unwrapResultUrl('https://duckduckgo.com/y.js?ad_domain=foo'), null);
  assert.equal(unwrapResultUrl('//duckduckgo.com/l/?uddg=javascript%3Aalert(1)'), null);
  assert.equal(unwrapResultUrl('https://mozilla.org/en-US/'), 'https://mozilla.org/en-US/');
});

test('parseDdgHtml extracts clean organic results and filters ads', () => {
  const html = `
    <div class="result result--ad">
      <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Sponsored Ad</a>
      <a class="result__snippet">Buy stuff</a>
    </div>
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.electronjs.org%2Fdocs">Electron Docs</a>
      <a class="result__snippet">Build desktop apps with JS.</a>
    </div>
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.electronjs.org%2Fdocs">Duplicate</a>
      <a class="result__snippet">Ignored duplicate.</a>
    </div>
  `;
  const results = parseDdgHtml(html);
  assert.equal(results.length, 1);
  assert.equal(results[0].title, 'Electron Docs');
  assert.equal(results[0].url, 'https://www.electronjs.org/docs');
  assert.equal(results[0].host, 'electronjs.org');
  assert.equal(results[0].displayUrl, 'electronjs.org › docs');
  assert.equal(results[0].snippet, 'Build desktop apps with JS.');
});

test('parseDdgLite and parseWikiSearch parse fallback payloads cleanly', () => {
  const liteHtml = `
    <table>
      <tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Frust-lang.org%2F">Rust</a></td></tr>
      <tr><td class="result-snippet">Fast and reliable language.</td></tr>
    </table>
  `;
  const lite = parseDdgLite(liteHtml);
  assert.equal(lite.length, 1);
  assert.equal(lite[0].url, 'https://rust-lang.org/');
  assert.equal(lite[0].snippet, 'Fast and reliable language.');

  const wiki = parseWikiSearch({
    query: {
      search: [{ title: 'TypeScript', snippet: '<span class="searchmatch">TypeScript</span> is typed JS.' }],
    },
  });
  assert.equal(wiki.length, 1);
  assert.equal(wiki[0].url, 'https://en.wikipedia.org/wiki/TypeScript');
  assert.equal(wiki[0].snippet, 'TypeScript is typed JS.');
  assert.equal(formatDisplayUrl('https://www.github.com/a/b/c/d').displayUrl, 'github.com › a › b › c');
});
