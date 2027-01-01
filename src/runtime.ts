import { mkdirSync } from 'node:fs';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Express } from 'express';
import { createApp } from './app.ts';
import type { Config } from './config.ts';
import { GarminClient } from './garmin/client.ts';
import { createMcpServer } from './mcp/server.ts';
import { SqliteOAuthProvider } from './oauth/provider.ts';

export interface Runtime {
  app: Express;
  close(): void;
}

// Node gives each address only 250 ms to connect before trying the next, and fails outright if all
// are slower, which breaks healthy connections from high-latency locations (e.g. Australia → US).
setDefaultAutoSelectFamilyAttemptTimeout(2500);

/** Build the whole server. `overrides` lets tests swap in a fake Garmin. */
export function buildRuntime(config: Config, overrides: { fetch?: typeof fetch } = {}): Runtime {
  mkdirSync(config.DATA_DIR, { recursive: true });
  // Only holds sign-ins (client registrations and token hashes), never Garmin data.
  const db = new Database(join(config.DATA_DIR, 'garmin-mcp.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  const garmin = new GarminClient({ apiKey: config.GARMIN_API_KEY, baseUrl: config.GARMIN_BASE_URL, fetch: overrides.fetch });
  const app = createApp({
    oauth: {
      publicUrl: config.PUBLIC_URL,
      provider: new SqliteOAuthProvider({ db, password: config.OAUTH_PASSWORD, resourceUrl: new URL('/mcp', config.PUBLIC_URL) }),
    },
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
    createMcpServer: (scopes) => createMcpServer(garmin, scopes),
  });
  return { app, close: () => db.close() };
}
