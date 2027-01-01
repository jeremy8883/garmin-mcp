import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { applyHaOptions } from '../src/haOptions.ts';
import { ENV, PUBLIC_URL, tempDir } from './helpers.ts';

describe('configuration', () => {
  it('reads Home Assistant add-on options; existing env wins and empty options are skipped', () => {
    const file = join(tempDir(), 'options.json');
    writeFileSync(file, JSON.stringify({ public_url: PUBLIC_URL, oauth_password: ENV.OAUTH_PASSWORD, garmin_api_key: 'from-ha', log_level: 'debug', extra: '' }));
    const env: NodeJS.ProcessEnv = { LOG_LEVEL: 'warn' };
    expect(applyHaOptions(env, file)).toBe(true);
    expect(env.EXTRA).toBeUndefined();
    expect(loadConfig(env)).toMatchObject({ GARMIN_API_KEY: 'from-ha', LOG_LEVEL: 'warn' });
  });

  it('is a no-op outside Home Assistant', () => {
    expect(applyHaOptions({}, '/nonexistent/options.json')).toBe(false);
  });

  it('names what is missing without printing values', () => {
    expect(() => loadConfig({ PUBLIC_URL })).toThrow(/GARMIN_API_KEY is required/);
    expect(() => loadConfig({ ...ENV, OAUTH_PASSWORD: 'hunter2' })).toThrow(/^(?!.*hunter2).*at least 12/s);
  });
});
