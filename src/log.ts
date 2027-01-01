import { AsyncLocalStorage } from 'node:async_hooks';
import { pino, type Logger } from 'pino';

interface LogContext {
  requestId?: string;
}

export const logContext = new AsyncLocalStorage<LogContext>();

/**
 * JSON logger. Never pass secrets, request headers or health data to it.
 * The redact list is a safety net, not the primary defence.
 */
export let log: Logger = makeLogger('info');

export function makeLogger(level: string): Logger {
  return pino({
    level,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    mixin: () => ({ ...logContext.getStore() }),
    redact: {
      paths: ['authorization', 'headers.authorization', 'req.headers.authorization', 'token', 'apiKey'],
      censor: '[redacted]',
    },
  });
}

export function setLogLevel(level: string): void {
  log = makeLogger(level);
}
