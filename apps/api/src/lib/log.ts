// Structured JSON server-side logging (spec.md §17/§19).
// One JSON object per line with timestamp, level, event and safe fields.
// Never pass passwords, session cookies or API keys here.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

type Fields = Record<string, unknown>;

const REDACTED = '[REDACTED]';
const TRUNCATED = '...[truncated]';
const MAX_STRING_LENGTH = 512;
const MAX_DEPTH = 5;
const MAX_ARRAY_ITEMS = 20;
const MAX_OBJECT_KEYS = 40;

const SENSITIVE_KEY =
  /(?:pass(?:word|wd)?|pwd|secret|token|auth(?:orization)?|cookie|api[-_]?key|access[-_]?key|private[-_]?key|credential|session|database[-_]?url|db[-_]?url|connection[-_]?string|signature|otp|bearer)/i;

const SENSITIVE_STRING_PATTERNS: RegExp[] = [
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^\s'"<>]+/gi,
  /\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|pwd|secret|client[-_]?secret|authorization|cookie|set-cookie)\s*[:=]\s*['"]?[^\s,;'"}]+/gi,
  /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/?#]+:[^\s/?#@]+@[^\s'"<>]+/g,
];

function stripControlCharacters(value: string): string {
  let result = '';
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    result += codePoint <= 0x1f || codePoint === 0x7f ? ' ' : character;
  }
  return result;
}

function safeString(value: string): string {
  let redacted = stripControlCharacters(value);
  for (const pattern of SENSITIVE_STRING_PATTERNS) {
    redacted = redacted.replace(pattern, REDACTED);
  }

  if (redacted.length <= MAX_STRING_LENGTH) return redacted;
  return (
    redacted.slice(0, MAX_STRING_LENGTH - TRUNCATED.length) + TRUNCATED
  );
}

function sanitize(
  value: unknown,
  depth: number,
  seen: WeakSet<object>
): unknown {
  if (typeof value === 'string') return safeString(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'bigint') return safeString(value.toString());
  if (typeof value !== 'object') return undefined;

  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);

  let result: unknown;
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitize(item, depth + 1, seen));
    if (value.length > MAX_ARRAY_ITEMS) {
      items.push(`[+${value.length - MAX_ARRAY_ITEMS} more]`);
    }
    result = items;
  } else {
    const record: Fields = {};
    const keys = Object.keys(value).slice(0, MAX_OBJECT_KEYS);
    for (const key of keys) {
      const safeKey = safeString(key);
      record[safeKey] = SENSITIVE_KEY.test(key)
        ? REDACTED
        : sanitize(
            (value as Fields)[key],
            depth + 1,
            seen
          );
    }
    result = record;
  }

  seen.delete(value);
  return result;
}

function emit(level: LogLevel, event: string, fields: Fields) {
  const record = sanitize(
    { ts: new Date().toISOString(), level, event, ...fields },
    0,
    new WeakSet<object>()
  ) as Fields;
  const line = JSON.stringify(record);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logDebug = (event: string, fields: Fields = {}) => emit('debug', event, fields);
export const logInfo = (event: string, fields: Fields = {}) => emit('info', event, fields);
export const logWarn = (event: string, fields: Fields = {}) => emit('warn', event, fields);
export const logError = (event: string, fields: Fields = {}) => emit('error', event, fields);

/** Error shape safe for logs (sanitized message + code only; no stack/secret leak). */
export function errorSummary(err: unknown): { message: string; code?: string } {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const message = safeString(err.message);
    return typeof code === 'string' && code
      ? { message, code: safeString(code) }
      : { message };
  }
  return { message: safeString(String(err)) };
}
