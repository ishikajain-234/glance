import type { Session } from 'electron';

export interface ParsedProxyConfig {
  mode: 'direct' | 'fixed_servers';
  proxyRules: string;
  label: string;
}

const ALLOWED_PROXY_SCHEMES = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

/**
 * Pure validator & normalizer for per-session proxy rules (supports `direct`, `tor`, or validated proxy URLs).
 */
export function parseProxyConfig(raw: string): ParsedProxyConfig {
  const clean = raw.trim();
  if (!clean || clean.toLowerCase() === 'direct') {
    return { mode: 'direct', proxyRules: '', label: 'Direct (No proxy)' };
  }
  if (clean.toLowerCase() === 'tor') {
    return {
      mode: 'fixed_servers',
      proxyRules: 'socks5://127.0.0.1:9050',
      label: 'Tor SOCKS5 (127.0.0.1:9050)',
    };
  }
  if (/\s/.test(clean)) {
    throw new Error('Proxy URL must not contain spaces.');
  }

  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Invalid proxy format. Use socks5://127.0.0.1:9050 or http://host:port');
  }

  if (!ALLOWED_PROXY_SCHEMES.has(parsed.protocol) || !parsed.hostname) {
    throw new Error('Proxy scheme must be http://, https://, socks4://, or socks5://');
  }

  const normalized = `${parsed.protocol}//${parsed.host}`;
  return { mode: 'fixed_servers', proxyRules: normalized, label: normalized };
}

/**
 * Applies validated proxy settings to a Chromium session while keeping local AI (Ollama) and MCP traffic direct.
 */
export async function applyProxyToSession(ses: Session, rawRule: string): Promise<ParsedProxyConfig> {
  const cfg = parseProxyConfig(rawRule);
  await ses.setProxy({
    mode: cfg.mode,
    ...(cfg.proxyRules ? { proxyRules: cfg.proxyRules, proxyBypassRules: 'localhost,127.0.0.1,<local>' } : {}),
  });
  return cfg;
}
