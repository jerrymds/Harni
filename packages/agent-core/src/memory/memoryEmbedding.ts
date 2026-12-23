import {
  isUnsafeMetadataHost,
  stripTrailingChars,
  type MemoryEmbeddingConfig,
  type MemoryEmbeddingPublicConfig,
} from '@harni/types';
import { fetchWithSafeRedirects } from '../utils/safeFetch.js';

export type EmbeddingFetchFn = typeof fetch;

const DEFAULT_EMBEDDING_TIMEOUT_MS = 10_000;
const MAX_EMBEDDING_INPUT_CHARS = 8_000;

/**
 * Serializes a Float32Array or number[] into a standalone Uint8Array suitable for SQLite BLOB storage.
 */
export function serializeVector(vec: Float32Array | number[]): Uint8Array {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return new Uint8Array(
    f32.buffer.slice(f32.byteOffset, f32.byteOffset + f32.byteLength),
  );
}

/**
 * Deserializes a SQLite BLOB Uint8Array safely into a Float32Array.
 */
export function deserializeVector(blob: Uint8Array): Float32Array {
  if (!(blob instanceof Uint8Array) || blob.byteLength === 0 || blob.byteLength % 4 !== 0) {
    return new Float32Array(0);
  }
  return new Float32Array(
    blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength),
  );
}

/**
 * Computes cosine similarity between two equal-length Float32Arrays.
 * Returns 0 on empty, mismatched, or zero-norm vectors.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(sim) ? sim : 0;
}

/**
 * Fuses FTS5 rankings and Vector similarity rankings using Reciprocal Rank Fusion (RRF),
 * plus domain boosts for pinned items, relatedFile matches, and a slight penalty for stale items.
 */
export function fuseRanksWithRrf<
  T extends { id: string; pinned?: boolean; stale?: boolean },
>(params: {
  ftsRanked: T[];
  vectorRanked: Array<{ id: string; similarity: number }>;
  itemsById: Map<string, T>;
  k?: number;
  relatedFileMatcher?: (item: T) => boolean;
}): T[] {
  const k = params.k ?? 60;
  const ftsRankById = new Map<string, number>();
  const vecRankById = new Map<string, number>();

  for (let i = 0; i < params.ftsRanked.length; i++) {
    const item = params.ftsRanked[i];
    if (item && !ftsRankById.has(item.id)) {
      ftsRankById.set(item.id, i + 1);
    }
  }

  for (let i = 0; i < params.vectorRanked.length; i++) {
    const entry = params.vectorRanked[i];
    if (entry && !vecRankById.has(entry.id)) {
      vecRankById.set(entry.id, i + 1);
    }
  }

  const candidateIds = new Set<string>([
    ...ftsRankById.keys(),
    ...vecRankById.keys(),
  ]);

  const scored: Array<{ item: T; score: number }> = [];

  for (const id of candidateIds) {
    const item = params.itemsById.get(id);
    if (!item) continue;

    const rFts = ftsRankById.get(id);
    const rVec = vecRankById.get(id);

    let score = 0;
    if (rFts !== undefined) {
      score += 1 / (k + rFts);
    }
    if (rVec !== undefined) {
      score += 1 / (k + rVec);
    }
    if (item.pinned) {
      score += 0.008;
    }
    if (params.relatedFileMatcher && params.relatedFileMatcher(item)) {
      score += 0.01;
    }
    if (item.stale) {
      score -= 0.012;
    }

    scored.push({ item, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ftsA = ftsRankById.get(a.item.id) ?? Number.MAX_SAFE_INTEGER;
    const ftsB = ftsRankById.get(b.item.id) ?? Number.MAX_SAFE_INTEGER;
    if (ftsA !== ftsB) return ftsA - ftsB;
    const vecA = vecRankById.get(a.item.id) ?? Number.MAX_SAFE_INTEGER;
    const vecB = vecRankById.get(b.item.id) ?? Number.MAX_SAFE_INTEGER;
    return vecA - vecB;
  });

  return scored.map((entry) => entry.item);
}

/**
 * OpenAI-compatible HTTP embeddings client supporting OpenAI, Ollama, and custom endpoints.
 * Gracefully degrades to `null` on disabled config, network failures, or malformed responses.
 */
export class MemoryEmbeddingClient {
  private readonly config: MemoryEmbeddingConfig;
  private readonly fetchFn: EmbeddingFetchFn;

  constructor(config: MemoryEmbeddingConfig, fetchFn?: EmbeddingFetchFn) {
    this.config = { ...config };
    this.fetchFn = fetchFn ?? globalThis.fetch;
  }

  public getConfig(): MemoryEmbeddingConfig {
    return { ...this.config };
  }

  public getPublicConfig(): MemoryEmbeddingPublicConfig {
    return {
      enabled: this.config.enabled,
      provider: this.config.provider,
      baseURL: this.config.baseURL,
      model: this.config.model,
      hasApiKey: Boolean(this.config.apiKey?.trim()),
    };
  }

  public async embedText(
    text: string,
    signal?: AbortSignal,
  ): Promise<Float32Array | null> {
    if (
      !this.config.enabled ||
      !this.config.baseURL.trim() ||
      !this.config.model.trim()
    ) {
      return null;
    }

    const trimmedInput = text.trim();
    if (!trimmedInput) {
      return null;
    }

    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(this.config.baseURL.trim());
    } catch {
      console.warn('[MemoryEmbeddingClient] Invalid embedding baseURL');
      return null;
    }
    if (
      (parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') ||
      isUnsafeMetadataHost(parsedBaseUrl.hostname)
    ) {
      console.warn('[MemoryEmbeddingClient] Blocked unsafe embedding baseURL');
      return null;
    }

    const endpoint = `${stripTrailingChars(this.config.baseURL.trim(), '/')}/embeddings`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const apiKey = this.config.apiKey?.trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(
      () => timeoutController.abort(),
      DEFAULT_EMBEDDING_TIMEOUT_MS,
    );
    const onExternalAbort = () => timeoutController.abort();

    if (signal?.aborted) {
      timeoutController.abort();
    } else if (signal) {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetchWithSafeRedirects(
        endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: this.config.model,
            input: trimmedInput.slice(0, MAX_EMBEDDING_INPUT_CHARS),
          }),
          signal: timeoutController.signal,
        },
        {
          fetchFn: this.fetchFn,
          validateUrl: (targetUrl) => {
            const parsed = new URL(targetUrl);
            if (
              (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
              isUnsafeMetadataHost(parsed.hostname)
            ) {
              throw new Error('Unsafe embedding redirect URL');
            }
          },
        },
      );

      if (!response.ok) {
        console.warn(
          `[MemoryEmbeddingClient] Embedding request failed with HTTP ${response.status}`,
        );
        return null;
      }

      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        console.warn('[MemoryEmbeddingClient] Invalid embedding response object');
        return null;
      }

      const data = (payload as { data?: unknown }).data;
      if (!Array.isArray(data) || data.length === 0) {
        console.warn('[MemoryEmbeddingClient] Missing data array in embedding response');
        return null;
      }

      const first = data[0];
      if (!first || typeof first !== 'object' || Array.isArray(first)) {
        console.warn('[MemoryEmbeddingClient] Invalid first item in embedding response');
        return null;
      }

      const embedding = (first as { embedding?: unknown }).embedding;
      if (
        !Array.isArray(embedding) ||
        embedding.length === 0 ||
        !embedding.every((n): n is number => typeof n === 'number' && Number.isFinite(n))
      ) {
        console.warn('[MemoryEmbeddingClient] Invalid embedding vector in response');
        return null;
      }

      return new Float32Array(embedding);
    } catch (err: unknown) {
      console.warn('[MemoryEmbeddingClient] Failed to fetch embedding:', err);
      return null;
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  public async embedBatch(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<Array<Float32Array | null>> {
    const results: Array<Float32Array | null> = texts.map(() => null);
    if (
      !this.config.enabled ||
      !this.config.baseURL.trim() ||
      !this.config.model.trim() ||
      texts.length === 0
    ) {
      return results;
    }

    const validEntries: Array<{ idx: number; text: string }> = [];
    for (let i = 0; i < texts.length; i++) {
      const trimmed = texts[i]?.trim();
      if (trimmed) {
        validEntries.push({ idx: i, text: trimmed.slice(0, MAX_EMBEDDING_INPUT_CHARS) });
      }
    }
    if (validEntries.length === 0) {
      return results;
    }

    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(this.config.baseURL.trim());
    } catch {
      console.warn('[MemoryEmbeddingClient] Invalid embedding baseURL');
      return results;
    }
    if (
      (parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') ||
      isUnsafeMetadataHost(parsedBaseUrl.hostname)
    ) {
      console.warn('[MemoryEmbeddingClient] Blocked unsafe embedding baseURL');
      return results;
    }

    const endpoint = `${stripTrailingChars(this.config.baseURL.trim(), '/')}/embeddings`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const apiKey = this.config.apiKey?.trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const BATCH_SIZE = 16;
    for (let start = 0; start < validEntries.length; start += BATCH_SIZE) {
      if (signal?.aborted) break;
      const chunk = validEntries.slice(start, start + BATCH_SIZE);

      const fallbackChunkSequential = async () => {
        for (const entry of chunk) {
          if (signal?.aborted) break;
          results[entry.idx] = await this.embedText(entry.text, signal);
        }
      };

      const timeoutController = new AbortController();
      const timer = setTimeout(
        () => timeoutController.abort(),
        DEFAULT_EMBEDDING_TIMEOUT_MS,
      );
      const onExternalAbort = () => timeoutController.abort();
      if (signal) {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }

      let shouldFallback = false;
      let shouldAbortBatch = false;
      try {
        const response = await fetchWithSafeRedirects(
          endpoint,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: this.config.model,
              input: chunk.length === 1 ? chunk[0]!.text : chunk.map((c) => c.text),
            }),
            signal: timeoutController.signal,
          },
          {
            fetchFn: this.fetchFn,
            validateUrl: (targetUrl) => {
              const parsed = new URL(targetUrl);
              if (
                (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
                isUnsafeMetadataHost(parsed.hostname)
              ) {
                throw new Error('Unsafe embedding redirect URL');
              }
            },
          },
        );

        if (!response.ok) {
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            console.warn(
              `[MemoryEmbeddingClient] Batch embedding aborted with HTTP ${response.status}`,
            );
            shouldAbortBatch = true;
          } else {
            shouldFallback = true;
          }
        } else {
          const payload: unknown = await response.json();
          const data =
            payload && typeof payload === 'object' && !Array.isArray(payload)
              ? (payload as { data?: unknown }).data
              : undefined;
          if (!Array.isArray(data) || data.length !== chunk.length) {
            shouldFallback = true;
          } else {
            const parsedVectors: Array<{ idx: number; vec: Float32Array }> = [];
            for (let pos = 0; pos < data.length; pos++) {
              const item = data[pos];
              if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
              const rec = item as { index?: unknown; embedding?: unknown };
              const targetPos =
                typeof rec.index === 'number' &&
                Number.isInteger(rec.index) &&
                rec.index >= 0 &&
                rec.index < chunk.length
                  ? rec.index
                  : pos;
              const entry = chunk[targetPos];
              if (!entry) continue;
              if (
                Array.isArray(rec.embedding) &&
                rec.embedding.length > 0 &&
                rec.embedding.every((n): n is number => typeof n === 'number' && Number.isFinite(n))
              ) {
                parsedVectors.push({ idx: entry.idx, vec: new Float32Array(rec.embedding) });
              }
            }
            if (parsedVectors.length !== chunk.length) {
              shouldFallback = true;
            } else {
              for (const item of parsedVectors) {
                results[item.idx] = item.vec;
              }
            }
          }
        }
      } catch {
        if (!signal?.aborted) {
          shouldFallback = true;
        }
      } finally {
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener('abort', onExternalAbort);
        }
      }

      if (shouldAbortBatch) {
        return texts.map(() => null);
      }

      if (shouldFallback && !signal?.aborted) {
        await fallbackChunkSequential();
      }
    }

    return results;
  }
}
