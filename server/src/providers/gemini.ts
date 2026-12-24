/**
 * Gemini via the Interactions API (POST /v1beta/interactions), verified 2026-12-12:
 * - auth header `x-goog-api-key`, `Api-Revision: 2026-05-20`
 * - stateless history: `input` = [{type:'user_input'|'model_output', content:[{type:'text',text}]}], `store:false`
 * - streaming SSE events `step.delta` with `delta.type === 'text'`, terminal `interaction.completed`, `error`
 * - JSON output via top-level `response_format: {type:'text', mime_type:'application/json', schema}`
 */
import { ProviderError } from '../lib/errors';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const API_REVISION = '2026-05-20';

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
}

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface LlmPort {
  streamReply(opts: { system: string; history: ChatMessage[]; signal: AbortSignal }): AsyncIterable<string>;
  generateJson<T>(opts: { system: string; input: string; schema: object; timeoutMs?: number }): Promise<T>;
  ping(): Promise<void>;
  readonly model: string;
  readonly reviewerModel: string;
}

/** Collapses consecutive same-role messages; the API expects alternating turns. */
export function toSteps(history: ChatMessage[]) {
  const merged: ChatMessage[] = [];
  for (const m of history) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.text += `\n${m.text}`;
    else merged.push({ ...m });
  }
  return merged.map((m) => ({
    type: m.role === 'user' ? 'user_input' : 'model_output',
    content: [{ type: 'text', text: m.text }],
  }));
}

/** Extracts a provider code from either the Interactions or the legacy Google error shape. */
export function parseGeminiError(status: number, bodyText: string): ProviderError {
  let code: string | undefined;
  let message = bodyText.slice(0, 300);
  try {
    const parsed: unknown = JSON.parse(bodyText);
    const obj = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { code?: unknown; message?: string; status?: string; details?: Array<{ reason?: string }> } };
    const e = obj?.error;
    if (e) {
      message = e.message ?? message;
      const reason = e.details?.find((d) => d.reason)?.reason;
      code = reason ?? (typeof e.code === 'string' ? e.code : e.status);
    }
  } catch {
    /* non-JSON body */
  }
  return new ProviderError('gemini', status, message, code);
}

export class GeminiClient implements LlmPort {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly reviewerModel: string,
  ) {}

  private headers() {
    return { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey, 'Api-Revision': API_REVISION };
  }

  async *streamReply({ system, history, signal }: { system: string; history: ChatMessage[]; signal: AbortSignal }): AsyncIterable<string> {
    const body = {
      model: this.model,
      store: false,
      stream: true,
      system_instruction: system,
      input: toSteps(history),
      generation_config: { thinking_level: 'minimal' satisfies ThinkingLevel, max_output_tokens: 350 },
    };
    // Abort if the first byte takes too long; a stalled stream is worse than an apology.
    const timeout = AbortSignal.timeout(10_000);
    const res = await fetch(`${BASE}/interactions?alt=sse`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, timeout]),
    }).catch((err: unknown) => {
      if (signal.aborted) throw err;
      throw new ProviderError('gemini', null, `network: ${(err as Error).message}`);
    });
    if (!res.ok || !res.body) throw parseGeminiError(res.status, await res.text().catch(() => ''));

    const decoder = new TextDecoder();
    let buffer = '';
    let event = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (signal.aborted) return;
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trimEnd();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('event:')) {
          event = line.slice(6).trim();
          continue;
        }
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let parsed: { event_type?: string; delta?: { type?: string; text?: string }; error?: { code?: string; message?: string } };
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        const type = parsed.event_type ?? event;
        if (type === 'error' || parsed.error) {
          throw new ProviderError('gemini', 500, parsed.error?.message ?? 'stream error', parsed.error?.code);
        }
        if (type === 'step.delta' && parsed.delta?.type === 'text' && parsed.delta.text) yield parsed.delta.text;
      }
    }
  }

  async generateJson<T>({ system, input, schema, timeoutMs = 45_000 }: { system: string; input: string; schema: object; timeoutMs?: number }): Promise<T> {
    const res = await fetch(`${BASE}/interactions`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        model: this.reviewerModel,
        store: false,
        system_instruction: system,
        input,
        generation_config: { thinking_level: 'low' satisfies ThinkingLevel, max_output_tokens: 6000 },
        response_format: { type: 'text', mime_type: 'application/json', schema },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: unknown) => {
      throw new ProviderError('gemini', null, `network: ${(err as Error).message}`);
    });
    const text = await res.text();
    if (!res.ok) throw parseGeminiError(res.status, text);
    const json = JSON.parse(text) as {
      status?: string;
      steps?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
    };
    const out = (json.steps ?? [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content ?? [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('');
    if (!out) throw new ProviderError('gemini', 502, `empty response (status ${json.status ?? 'unknown'})`);
    try {
      return JSON.parse(out) as T;
    } catch {
      throw new ProviderError('gemini', 502, `invalid JSON from reviewer (status ${json.status ?? 'unknown'})`);
    }
  }

  /** Free metadata call: proves the key works and both configured models exist. */
  async ping(): Promise<void> {
    for (const model of new Set([this.model, this.reviewerModel])) {
      const res = await fetch(`${BASE}/models/${model}`, { headers: { 'x-goog-api-key': this.apiKey }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw parseGeminiError(res.status, await res.text().catch(() => ''));
    }
  }
}
