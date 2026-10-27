// Structured JSON server-side logging (spec.md §17/§19).
// One JSON object per line with timestamp, level, event and safe fields.
// Never pass passwords, session cookies or API keys here.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

type Fields = Record<string, unknown>;

function emit(level: LogLevel, event: string, fields: Fields) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logDebug = (event: string, fields: Fields = {}) => emit('debug', event, fields);
export const logInfo = (event: string, fields: Fields = {}) => emit('info', event, fields);
export const logWarn = (event: string, fields: Fields = {}) => emit('warn', event, fields);
export const logError = (event: string, fields: Fields = {}) => emit('error', event, fields);

/** Error shape safe for logs (message + code only; no stack/secret leak). */
export function errorSummary(err: unknown): { message: string; code?: string } {
  if (err instanceof Error) {
    const code = (err as { code?: string }).code;
    return code ? { message: err.message, code } : { message: err.message };
  }
  return { message: String(err) };
}
