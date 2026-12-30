import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextActiveTabId,
  partitionForTab,
  sanitizeDownloadFilename,
  uniqueDownloadPath,
} from '../src/main/tabs';
import { extractReaderArticle } from '../src/main/page-reader';

test('partitionForTab isolates private, agent, and named containers', () => {
  assert.equal(partitionForTab('tab-1', 'normal'), 'persist:main');
  assert.equal(partitionForTab('tab-1', 'normal', 'work'), 'persist:container-work');
  assert.equal(partitionForTab('tab-1', 'normal', 'shopping'), 'persist:container-shopping');
  assert.equal(partitionForTab('tab-2', 'private', 'work'), 'private-tab-2');
  assert.equal(partitionForTab('tab-3', 'agent', 'work'), 'agent-tab-3');
});

test('nextActiveTabId picks adjacent tab when closing active tab', () => {
  const order = ['t1', 't2', 't3'];
  assert.equal(nextActiveTabId(order, 't2', 't2'), 't3');
  assert.equal(nextActiveTabId(order, 't3', 't3'), 't2');
  assert.equal(nextActiveTabId(order, 't1', 't2'), 't2');
  assert.equal(nextActiveTabId(['t1'], 't1', 't1'), null);
});

test('sanitizeDownloadFilename strips directory traversal paths cleanly', () => {
  assert.equal(sanitizeDownloadFilename('../../.ssh/authorized_keys'), 'authorized_keys');
  assert.equal(sanitizeDownloadFilename('..\\..\\evil.sh'), 'evil.sh');
  assert.equal(sanitizeDownloadFilename('..'), 'download');
  assert.equal(sanitizeDownloadFilename('report.pdf'), 'report.pdf');
});

test('uniqueDownloadPath avoids overwriting existing files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glance-dl-'));
  try {
    const first = uniqueDownloadPath(tmpDir, 'report.pdf');
    assert.equal(first, path.join(tmpDir, 'report.pdf'));
    fs.writeFileSync(first, 'v1');

    const second = uniqueDownloadPath(tmpDir, 'report.pdf');
    assert.equal(second, path.join(tmpDir, 'report (1).pdf'));
    fs.writeFileSync(second, 'v2');

    const third = uniqueDownloadPath(tmpDir, 'report.pdf');
    assert.equal(third, path.join(tmpDir, 'report (2).pdf'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractReaderArticle extracts clean article HTML and title', () => {
  const html = `<!doctype html><html><head><title>Deep Dive</title></head><body>
    <nav>Home About Contact</nav>
    <article><h1>Deep Dive into Browsers</h1>
      <p>Modern browsers isolate tabs into separate OS processes for security and stability.</p>
      <p>Reader mode strips away navigation bars and ads so users can focus on long-form prose.</p>
    </article>
  </body></html>`;
  const article = extractReaderArticle(html, 'https://example.com/post');
  assert.ok(article);
  assert.match(article.title, /Deep Dive/);
  assert.match(article.contentHtml, /separate OS processes/);
  assert.doesNotMatch(article.contentHtml, /Home About Contact/);
});
