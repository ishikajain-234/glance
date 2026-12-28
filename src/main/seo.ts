import type { WebContents } from 'electron';
import type { AiProviderMode, SeoCheckItem, SeoReport } from '../shared/types';
import { isSafeWebUrl } from '../shared/url';
import { runGeminiTurn } from './ai';

export interface RawSeoData {
  url: string;
  title: string;
  description: string;
  canonical: string;
  robots: string;
  viewport: string;
  lang: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  twitterCard: string;
  h1Texts: string[];
  h2Count: number;
  h3Count: number;
  totalImages: number;
  missingAltImages: number;
  internalLinks: number;
  externalLinks: number;
  wordCount: number;
  structuredDataTypes: string[];
}

/**
 * Self-contained DOM inspector executed inside the active web tab.
 */
export function collectSeoInDom(): RawSeoData {
  const getMeta = (attr: 'name' | 'property', val: string): string =>
    document.querySelector(`meta[${attr}="${val}"]`)?.getAttribute('content')?.trim() || '';

  const canonical =
    document.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() || '';

  const h1Texts = Array.from(document.querySelectorAll('h1'))
    .map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 5);

  const imgs = Array.from(document.querySelectorAll('img'));
  const missingAltImages = imgs.filter(
    (img) => !img.hasAttribute('alt') || !(img.getAttribute('alt') || '').trim()
  ).length;

  const pageHost = window.location.hostname;
  let internalLinks = 0;
  let externalLinks = 0;
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    try {
      const parsed = new URL(a.href, window.location.href);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (parsed.hostname === pageHost) internalLinks += 1;
        else externalLinks += 1;
      }
    } catch {
      // ignore invalid links
    }
  }

  const structuredDataTypes: string[] = [];
  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]')
  )) {
    try {
      const parsed = JSON.parse(script.textContent || '{}') as { '@type'?: string | string[] };
      if (typeof parsed['@type'] === 'string') structuredDataTypes.push(parsed['@type']);
      else if (Array.isArray(parsed['@type'])) structuredDataTypes.push(...parsed['@type']);
    } catch {
      // ignore invalid JSON-LD
    }
  }

  const bodyText = (document.body?.innerText || '').trim();
  const wordCount = bodyText ? bodyText.split(/\s+/).length : 0;

  return {
    url: window.location.href,
    title: (document.title || '').trim(),
    description: getMeta('name', 'description'),
    canonical,
    robots: getMeta('name', 'robots'),
    viewport: getMeta('name', 'viewport'),
    lang: (document.documentElement.getAttribute('lang') || '').trim(),
    ogTitle: getMeta('property', 'og:title'),
    ogDescription: getMeta('property', 'og:description'),
    ogImage: getMeta('property', 'og:image'),
    twitterCard: getMeta('name', 'twitter:card'),
    h1Texts,
    h2Count: document.querySelectorAll('h2').length,
    h3Count: document.querySelectorAll('h3').length,
    totalImages: imgs.length,
    missingAltImages,
    internalLinks,
    externalLinks,
    wordCount,
    structuredDataTypes,
  };
}

/**
 * Pure SEO evaluator: scores 0..100 across core technical & on-page SEO checks.
 */
export function evaluateSeoReport(raw: RawSeoData): SeoReport {
  const checks: SeoCheckItem[] = [];
  let earned = 0;

  // 1. Title tag (18 pts)
  const titleLen = raw.title.length;
  if (titleLen >= 30 && titleLen <= 65) {
    earned += 18;
    checks.push({ id: 'title', label: 'Title Tag', status: 'pass', detail: `${titleLen} chars ("${raw.title.slice(0, 48)}")` });
  } else if (titleLen > 0) {
    earned += 10;
    checks.push({
      id: 'title',
      label: 'Title Tag',
      status: 'warn',
      detail: `${titleLen} chars (aim for 30–65 chars)`,
    });
  } else {
    checks.push({ id: 'title', label: 'Title Tag', status: 'fail', detail: 'Missing <title>' });
  }

  // 2. Meta Description (16 pts)
  const descLen = raw.description.length;
  if (descLen >= 70 && descLen <= 165) {
    earned += 16;
    checks.push({ id: 'description', label: 'Meta Description', status: 'pass', detail: `${descLen} chars` });
  } else if (descLen > 0) {
    earned += 8;
    checks.push({
      id: 'description',
      label: 'Meta Description',
      status: 'warn',
      detail: `${descLen} chars (aim for 70–165 chars)`,
    });
  } else {
    checks.push({ id: 'description', label: 'Meta Description', status: 'fail', detail: 'Missing meta description' });
  }

  // 3. H1 Heading (14 pts)
  const h1Count = raw.h1Texts.length;
  if (h1Count === 1) {
    earned += 14;
    checks.push({ id: 'h1', label: 'Single H1', status: 'pass', detail: `"${raw.h1Texts[0].slice(0, 45)}"` });
  } else if (h1Count > 1) {
    earned += 8;
    checks.push({ id: 'h1', label: 'Single H1', status: 'warn', detail: `${h1Count} H1 tags found (prefer 1)` });
  } else {
    checks.push({ id: 'h1', label: 'Single H1', status: 'fail', detail: 'No <h1> heading found' });
  }

  // 4. Canonical & Robots (12 pts)
  if (raw.canonical) {
    earned += 12;
    checks.push({ id: 'canonical', label: 'Canonical URL', status: 'pass', detail: raw.canonical.slice(0, 55) });
  } else {
    checks.push({ id: 'canonical', label: 'Canonical URL', status: 'warn', detail: 'Missing rel="canonical"' });
  }

  // 5. Image Alt Coverage (12 pts)
  if (raw.totalImages === 0 || raw.missingAltImages === 0) {
    earned += 12;
    checks.push({
      id: 'alt',
      label: 'Image Alt Text',
      status: 'pass',
      detail: raw.totalImages === 0 ? 'No images' : `All ${raw.totalImages} images have alt`,
    });
  } else {
    earned += 4;
    checks.push({
      id: 'alt',
      label: 'Image Alt Text',
      status: 'warn',
      detail: `${raw.missingAltImages}/${raw.totalImages} images missing alt attribute`,
    });
  }

  // 6. Mobile Viewport & HTML lang (10 pts)
  if (raw.viewport && raw.lang) {
    earned += 10;
    checks.push({ id: 'mobile', label: 'Mobile & Lang', status: 'pass', detail: `viewport set · lang="${raw.lang}"` });
  } else if (raw.viewport || raw.lang) {
    earned += 5;
    checks.push({
      id: 'mobile',
      label: 'Mobile & Lang',
      status: 'warn',
      detail: !raw.viewport ? 'Missing viewport meta' : 'Missing <html lang>',
    });
  } else {
    checks.push({ id: 'mobile', label: 'Mobile & Lang', status: 'fail', detail: 'Missing viewport and html lang' });
  }

  // 7. Social / OpenGraph & Twitter (10 pts)
  const ogComplete = Boolean(raw.ogTitle && raw.ogDescription && raw.ogImage);
  const hasTwitterCard = Boolean(raw.twitterCard);
  if (ogComplete) {
    earned += 10;
    checks.push({ id: 'social', label: 'OpenGraph / Social', status: 'pass', detail: 'og:title, og:description & og:image present' });
  } else if (raw.ogTitle || hasTwitterCard) {
    earned += 5;
    checks.push({ id: 'social', label: 'OpenGraph / Social', status: 'warn', detail: 'Partial OpenGraph / Twitter meta' });
  } else {
    checks.push({ id: 'social', label: 'OpenGraph / Social', status: 'warn', detail: 'Missing OpenGraph tags' });
  }

  // 8. Structured Data & Content Depth (8 pts)
  if (raw.structuredDataTypes.length > 0 && raw.wordCount >= 250) {
    earned += 8;
    checks.push({
      id: 'schema',
      label: 'Schema & Content',
      status: 'pass',
      detail: `${raw.wordCount} words · JSON-LD: ${raw.structuredDataTypes.slice(0, 3).join(', ')}`,
    });
  } else if (raw.wordCount >= 200 || raw.structuredDataTypes.length > 0) {
    earned += 4;
    checks.push({
      id: 'schema',
      label: 'Schema & Content',
      status: 'warn',
      detail: `${raw.wordCount} words · ${raw.structuredDataTypes.length > 0 ? raw.structuredDataTypes.join(', ') : 'No JSON-LD schema'}`,
    });
  } else {
    checks.push({
      id: 'schema',
      label: 'Schema & Content',
      status: 'warn',
      detail: `Thin content (${raw.wordCount} words), no JSON-LD schema`,
    });
  }

  if (/noindex/i.test(raw.robots)) {
    earned = Math.max(0, earned - 20);
    checks.unshift({ id: 'robots', label: 'Indexing', status: 'fail', detail: `Blocked by robots: "${raw.robots}"` });
  }

  return {
    url: raw.url,
    score: Math.max(0, Math.min(100, earned)),
    title: raw.title,
    description: raw.description,
    canonical: raw.canonical,
    robots: raw.robots,
    h1Count,
    h2Count: raw.h2Count,
    h3Count: raw.h3Count,
    totalImages: raw.totalImages,
    missingAltImages: raw.missingAltImages,
    internalLinks: raw.internalLinks,
    externalLinks: raw.externalLinks,
    wordCount: raw.wordCount,
    hasViewport: Boolean(raw.viewport),
    lang: raw.lang,
    ogComplete,
    hasTwitterCard,
    structuredDataTypes: raw.structuredDataTypes,
    checks,
  };
}

export async function analyzePageSeo(wc: WebContents): Promise<SeoReport> {
  const url = wc.getURL();
  if (!isSafeWebUrl(url)) {
    throw new Error('Open an http(s) website first to run an SEO audit.');
  }
  const raw = (await wc.executeJavaScript(`(${collectSeoInDom.toString()})()`)) as RawSeoData;
  return evaluateSeoReport(raw);
}

export function formatSeoMarkdown(report: SeoReport): string {
  const icon = (s: SeoCheckItem['status']) => (s === 'pass' ? '[PASS]' : s === 'warn' ? '[WARN]' : '[FAIL]');
  return [
    `# SEO Audit (${report.score}/100) — ${report.url}`,
    `Words: ${report.wordCount} | H1/H2/H3: ${report.h1Count}/${report.h2Count}/${report.h3Count} | Links (int/ext): ${report.internalLinks}/${report.externalLinks}`,
    '',
    ...report.checks.map((c) => `- ${icon(c.status)} **${c.label}**: ${c.detail}`),
  ].join('\n');
}

export async function suggestSeoImprovements(
  report: SeoReport,
  apiKey: string,
  provider: AiProviderMode = 'local'
): Promise<{ model: string; text: string }> {
  const prompt = [
    `Analyze this webpage SEO report (${report.score}/100) and suggest:`,
    `1) An improved <title> (30–60 chars)`,
    `2) An improved <meta description> (120–155 chars)`,
    `3) Top 3 concise SEO fixes`,
    '',
    formatSeoMarkdown(report),
  ].join('\n');

  const res = await runGeminiTurn({
    apiKey,
    provider,
    task: 'ask',
    systemInstruction: 'You are an expert technical SEO auditor. Be concise and practical.',
    input: prompt,
    maxOutputTokens: 500,
  });
  return { model: res.model, text: res.text };
}
