const OLLAMA_EMBED_URL = 'http://127.0.0.1:11434/api/embeddings';

/**
 * Pure helper: splits long webpage or PDF text into overlapping chunks for local RAG.
 */
export function chunkText(text: string, chunkSize = 600, overlap = 100): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const chunks: string[] = [];
  const step = Math.max(100, chunkSize - overlap);
  for (let start = 0; start < clean.length && chunks.length < 30; start += step) {
    chunks.push(clean.slice(start, start + chunkSize));
  }
  return chunks;
}

/**
 * Pure helper: computes cosine similarity between two embedding vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function embedText(
  prompt: string,
  model = 'nomic-embed-text:latest'
): Promise<number[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(OLLAMA_EMBED_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: prompt.slice(0, 2000) }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { embedding?: number[] };
    return Array.isArray(data.embedding) ? data.embedding : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ranks text chunks against a user question using local `nomic-embed-text` embeddings,
 * falling back cleanly to keyword overlap if embeddings are unavailable.
 */
export async function rankChunksByQuery(
  query: string,
  chunks: string[],
  topK = 4
): Promise<string[]> {
  if (chunks.length <= topK) return chunks;

  const qVec = await embedText(query);
  if (qVec) {
    const scored: Array<{ chunk: string; score: number }> = [];
    for (const chunk of chunks.slice(0, 16)) {
      const cVec = await embedText(chunk);
      scored.push({ chunk, score: cVec ? cosineSimilarity(qVec, cVec) : 0 });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((s) => s.chunk);
  }

  // Keyword overlap fallback
  const terms = query
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length >= 3);
  const ranked = chunks.map((chunk) => {
    const low = chunk.toLowerCase();
    const hits = terms.reduce((acc, t) => acc + (low.includes(t) ? 1 : 0), 0);
    return { chunk, hits };
  });
  ranked.sort((a, b) => b.hits - a.hits);
  return ranked.slice(0, topK).map((r) => r.chunk);
}
