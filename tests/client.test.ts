import { describe, expect, it } from 'vitest';
import { GarminClient } from '../src/garmin/client.ts';
import { fakeGarmin } from './fakeGarmin.ts';

const PATH = '/activity-service/activity/123';
function setup() {
  let time = Date.parse('2027-01-01T00:00:00Z');
  const fake = fakeGarmin({ now: () => time });
  const client = new GarminClient({ apiKey: 'key', baseUrl: 'https://garmin.test', fetch: fake.fetch, now: () => time });
  const exchanges = () => fake.calls.filter((c) => c.method === 'POST').length;
  return { ...fake, client, exchanges, advance: (ms: number) => void (time += ms) };
}

describe('GarminClient', () => {
  it('exchanges the key once for concurrent requests, then sends the bearer token', async () => {
    const t = setup();
    await Promise.all([t.client.get(PATH), t.client.get('/other')]);
    expect(t.exchanges()).toBe(1);
    expect(t.calls[0]!.auth).toBe('ApiKey key');
    expect(t.calls[1]!.auth).toMatch(/^Bearer h\./);
  });

  it('caches responses briefly and renews the token before it expires', async () => {
    const t = setup();
    await t.client.get(PATH);
    await t.client.get(PATH);
    expect(t.calls.length).toBe(2);
    t.advance(23.5 * 60 * 60 * 1000);
    await t.client.get(PATH);
    expect(t.exchanges()).toBe(2);
  });

  it('gets a new token once on 401', async () => {
    const t = setup();
    t.failNext.push(401);
    expect(await t.client.get(PATH)).toMatchObject({ activityId: 123 });
    expect(t.exchanges()).toBe(2);
    t.failNext.push(401, 401);
    await expect(t.client.get('/other')).rejects.toThrow('HTTP 401');
  });

  it('treats an empty response as no data', async () => {
    expect(await setup().client.get('/nothing')).toBeNull();
  });

  it('explains an expired key and rate limits without passing on Garmin error bodies', async () => {
    const t = setup();
    t.setKeyStatus(401);
    const err = await t.client.get(PATH).catch((e: Error) => e.message);
    expect(err).toContain('personalApiToken');
    expect(err).not.toContain('SECRET');
    t.setKeyStatus(200);
    t.failNext.push(429);
    await expect(t.client.get(PATH)).rejects.toThrow('rate limiting');
  });
});
