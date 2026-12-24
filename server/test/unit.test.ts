import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env';
import { ProviderError, classifyError, AppError } from '../src/lib/errors';
import { redact } from '../src/lib/logger';
import { parseGeminiError, toSteps } from '../src/providers/gemini';
import { TextChunker, isBackchannel, isSubstantive, toSpeakable } from '../src/agent/chunker';
import { buildSystemPrompt, CORE_PROMPT } from '../src/agent/prompt';

const baseEnv = {
  MONGODB_URI: 'mongodb+srv://u:p@cluster.example.net',
  LIVEKIT_URL: 'wss://demo.livekit.cloud',
  LIVEKIT_API_KEY: 'k',
  LIVEKIT_API_SECRET: 's',
  DEEPGRAM_API_KEY: 'd',
  GEMINI_API_KEY: 'g',
};

describe('config', () => {
  it('applies safe defaults', () => {
    const c = loadConfig(baseEnv);
    expect(c.demo.maxCallSeconds).toBe(180);
    expect(c.demo.enabled).toBe(true);
    expect(c.gemini.model).toBe('gemini-3.5-flash-lite');
    expect(c.clientOrigins).toEqual(['http://localhost:5173']);
  });
  it('lists every problem at once', () => {
    try {
      loadConfig({ CALL_MAX_SECONDS: '5', DEMO_ENABLED: 'maybe' });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as Error).message;
      for (const name of ['MONGODB_URI', 'LIVEKIT_URL', 'DEEPGRAM_API_KEY', 'GEMINI_API_KEY', 'CALL_MAX_SECONDS', 'DEMO_ENABLED']) expect(msg).toContain(name);
    }
  });
  it('derives a private IP salt when none is set', () => {
    const salt = (e: object) => loadConfig({ ...baseEnv, ...e }).secrets.ipHashSalt;
    expect(salt({})).toMatch(/^[0-9a-f]{64}$/);
    expect(salt({ LIVEKIT_API_SECRET: 'another' })).not.toBe(salt({}));
    expect(salt({ IP_HASH_SALT: 'mine' })).toBe('mine');
  });
  it('rejects non-origin CLIENT_URL entries', () => {
    expect(() => loadConfig({ ...baseEnv, CLIENT_URL: 'https://a.com/path' })).toThrow(/CLIENT_URL/);
  });
});

describe('error classification', () => {
  const g = (status: number | null, code?: string) => classifyError(new ProviderError('gemini', status, 'x', code)).code;
  it('maps Gemini failures to visitor-facing codes', () => {
    expect(g(429, 'rate_limit_exceeded')).toBe('LLM_QUOTA');
    expect(g(429, 'quota_exceeded')).toBe('LLM_QUOTA');
    expect(g(400, 'API_KEY_INVALID')).toBe('LLM_AUTH');
    expect(g(403)).toBe('LLM_AUTH');
    expect(g(404, 'not_found')).toBe('LLM_MODEL_RETIRED');
    expect(g(503)).toBe('LLM_UNAVAILABLE');
    expect(g(null)).toBe('LLM_UNAVAILABLE');
  });
  it('maps Deepgram failures', () => {
    expect(classifyError(new ProviderError('deepgram-stt', 401, 'x')).code).toBe('VOICE_AUTH');
    expect(classifyError(new ProviderError('deepgram-tts', 402, 'x')).code).toBe('VOICE_QUOTA');
    expect(classifyError(new ProviderError('deepgram-stt', null, 'x')).code).toBe('VOICE_UNAVAILABLE');
  });
  it('treats only 429 rate limits and 5xx as transient', () => {
    expect(new ProviderError('gemini', 429, 'x', 'rate_limit_exceeded').transient).toBe(true);
    expect(new ProviderError('gemini', 429, 'x', 'quota_exceeded').transient).toBe(false);
    expect(new ProviderError('gemini', 400, 'x').transient).toBe(false);
    expect(new ProviderError('gemini', 503, 'x').transient).toBe(true);
  });
  it('passes AppErrors through and hides unknown errors', () => {
    expect(classifyError(new AppError('DAILY_LIMIT')).code).toBe('DAILY_LIMIT');
    expect(classifyError(new Error('boom')).code).toBe('INTERNAL');
  });
});

describe('gemini helpers', () => {
  it('parses both error shapes', () => {
    const legacy = JSON.stringify([{ error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }]);
    expect(parseGeminiError(400, legacy).providerCode).toBe('API_KEY_INVALID');
    const modern = JSON.stringify({ error: { message: 'Model not found', code: 'not_found' } });
    expect(parseGeminiError(404, modern).providerCode).toBe('not_found');
    expect(parseGeminiError(502, '<html>').status).toBe(502);
  });
  it('merges consecutive same-role turns into alternating steps', () => {
    const steps = toSteps([
      { role: 'user', text: 'a' },
      { role: 'user', text: 'b' },
      { role: 'model', text: 'c' },
    ]);
    expect(steps).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'a\nb' }] },
      { type: 'model_output', content: [{ type: 'text', text: 'c' }] },
    ]);
  });
});

describe('redaction', () => {
  it('masks keys and connection-string passwords', () => {
    const out = redact('key AIzaSyA1234567890abcdefghijklmnopqrstuv and mongodb+srv://user:hunter2@host/db and Token abcdefghijklmnopqrstuvwxyz');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('AIzaSyA1234567890');
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz');
  });
});

describe('TextChunker', () => {
  it('releases an early first clause, then whole sentences', () => {
    const c = new TextChunker();
    expect(c.push('So you were charged twice this month,')).toEqual([]);
    expect(c.push(' which is frustrating. Let me')).toEqual(['So you were charged twice this month,', 'which is frustrating.']);
    expect(c.push(' check that. Could you')).toEqual(['Let me check that.']);
    expect(c.end()).toBe('Could you');
  });
  it('does not split decimals or titles', () => {
    const c = new TextChunker();
    expect(c.push('It is 3.5 GB for Dr. Lee today. Next')).toEqual(['It is 3.5 GB for Dr. Lee today.']);
  });
  it('waits for the character after punctuation', () => {
    const c = new TextChunker();
    expect(c.push('Thanks.')).toEqual([]);
    expect(c.push(' ')).toEqual(['Thanks.']);
  });
  it('strips markdown and emoji', () => {
    expect(toSpeakable('**Sure!** 👍\n- item')).toBe('Sure! item');
  });
});

describe('turn-taking heuristics', () => {
  it('recognises backchannels in many spellings', () => {
    for (const s of ['Mhmm.', 'mm-hmm', 'uh-huh', 'Okay.', 'yeah okay', 'Hmmm']) expect(isBackchannel(s), s).toBe(true);
    for (const s of ['Wait, stop', 'Sorry to interrupt', 'No', 'yeah but I was charged twice']) expect(isBackchannel(s), s).toBe(false);
  });
  it('substantive speech interrupts, noise does not', () => {
    expect(isSubstantive('Sorry')).toBe(true);
    expect(isSubstantive('mhmm')).toBe(false);
    expect(isSubstantive('')).toBe(false);
  });
});

describe('system prompt', () => {
  it('keeps the core intact and appends guidelines after it', () => {
    const p = buildSystemPrompt(CORE_PROMPT, [{ id: 'g1', text: 'Confirm the date before the amount.', addedInVersion: 2, rationale: '' }]);
    expect(p.startsWith(CORE_PROMPT)).toBe(true);
    expect(p).toContain('- Confirm the date before the amount.');
    expect(buildSystemPrompt(CORE_PROMPT, [])).toBe(CORE_PROMPT);
  });
});
