/**
 * Gemini embeddings (`gemini-embedding-2`, 768 dimensions), checked against the docs on 2026-12-24.
 * This model takes its task as a prefix in the text rather than as a parameter, and returns normalised vectors.
 */
import { ProviderError } from '../lib/errors';
import { parseGeminiError } from './gemini';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const EMBEDDING_MODEL = 'gemini-embedding-2';
const DIMENSIONS = 768;
/** The API takes at most 100 texts at a time. */
export const EMBED_BATCH = 100;

export interface EmbeddingPort {
  embedQuery(text: string, signal?: AbortSignal): Promise<number[]>;
  /** At most EMBED_BATCH texts. */
  embedPassages(passages: Array<{ title: string; text: string }>): Promise<number[][]>;
}

export class GeminiEmbeddings implements EmbeddingPort {
  constructor(private readonly apiKey: string) {}

  private async post<T>(method: string, body: object, signal: AbortSignal): Promise<T> {
    const res = await fetch(`${BASE}/${EMBEDDING_MODEL}:${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify(body),
      signal,
    }).catch((err: unknown) => {
      throw new ProviderError('gemini', null, `network: ${(err as Error).message}`);
    });
    if (!res.ok) throw parseGeminiError(res.status, await res.text().catch(() => ''));
    return (await res.json()) as T;
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    const timeout = AbortSignal.timeout(5000);
    const out = await this.post<{ embedding: { values: number[] } }>(
      'embedContent',
      { content: { parts: [{ text: `task: question answering | query: ${text}` }] }, output_dimensionality: DIMENSIONS },
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    return out.embedding.values;
  }

  async embedPassages(passages: Array<{ title: string; text: string }>): Promise<number[][]> {
    const out = await this.post<{ embeddings: Array<{ values: number[] }> }>(
      'batchEmbedContents',
      {
        requests: passages.map((p) => ({
          model: `models/${EMBEDDING_MODEL}`,
          content: { parts: [{ text: `title: ${p.title} | text: ${p.text}` }] },
          output_dimensionality: DIMENSIONS,
        })),
      },
      AbortSignal.timeout(60_000),
    );
    if (out.embeddings?.length !== passages.length) throw new ProviderError('gemini', 502, 'wrong number of embeddings');
    return out.embeddings.map((e) => e.values);
  }
}
