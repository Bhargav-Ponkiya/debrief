/**
 * Structured JSON logger. One line per event, fields not interpolated into the message.
 * Never pass transcripts, IP addresses or credentials as fields.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let minLevel: Level = 'info';
let pretty = false;

export function configureLogger(opts: { level: Level; pretty: boolean }): void {
  minLevel = opts.level;
  pretty = opts.pretty;
}

/** Masks credentials that might appear inside provider error messages or URLs. */
export function redact(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{35}/g, 'AIza***')
    .replace(/(mongodb(?:\+srv)?:\/\/[^:\s/]+:)[^@\s]+@/g, '$1***@')
    .replace(/\b(Token|Bearer)\s+[A-Za-z0-9._-]{20,}/g, '$1 ***')
    .replace(/([?&]key=)[A-Za-z0-9_-]{20,}/g, '$1***');
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    return { name: err.name, message: redact(err.message), stack: err.stack ? redact(err.stack.split('\n').slice(0, 6).join('\n')) : undefined };
  }
  return { message: redact(String(err)) };
}

function write(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (ORDER[level] < ORDER[minLevel]) return;
  const entry: Record<string, unknown> = { t: new Date().toISOString(), level, msg };
  if (fields) {
    for (const [k, v] of Object.entries(fields)) entry[k] = k === 'err' ? serializeError(v) : v;
  }
  const line = pretty
    ? `${entry.t} ${level.toUpperCase().padEnd(5)} ${msg}${fields ? ' ' + JSON.stringify(Object.fromEntries(Object.entries(entry).filter(([k]) => !['t', 'level', 'msg'].includes(k)))) : ''}`
    : JSON.stringify(entry);
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

function make(base: Record<string, unknown>): Logger {
  return {
    debug: (m, f) => write('debug', m, { ...base, ...f }),
    info: (m, f) => write('info', m, { ...base, ...f }),
    warn: (m, f) => write('warn', m, { ...base, ...f }),
    error: (m, f) => write('error', m, { ...base, ...f }),
    child: (f) => make({ ...base, ...f }),
  };
}

export const logger: Logger = make({});
