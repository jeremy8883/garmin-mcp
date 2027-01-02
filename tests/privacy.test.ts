import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { passwordLogin } from '../scripts/oauthLogin.ts';
import { loadConfig } from '../src/config.ts';
import { buildRuntime } from '../src/runtime.ts';
import { projectActivityListItem } from '../src/garmin/project.ts';
import { SCOPES, type Scope } from '../src/scopes.ts';
import { fakeGarmin } from './fakeGarmin.ts';
import { ENV, OAUTH_PASSWORD, listen, tempDir } from './helpers.ts';

const ALL = Object.keys(SCOPES) as Scope[];
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** Sign in through the real OAuth flow with these boxes ticked. */
async function connect(scopes: Scope[]) {
  const garmin = fakeGarmin();
  const rt = buildRuntime(loadConfig({ ...ENV, DATA_DIR: tempDir() }), { fetch: garmin.fetch });
  cleanup.push(() => rt.close());
  const srv = await listen(rt.app);
  cleanup.push(srv.close);
  const { accessToken } = await passwordLogin(srv.url, OAUTH_PASSWORD, scopes);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(srv.url + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }));
  cleanup.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: (r.content as { text: string }[])[0]!.text };
  };
  const tools = async () => (await client.listTools()).tools.map((t) => t.name);
  return { call, tools, client, garmin };
}

const day = { start_date: '2027-01-01', end_date: '2027-01-01' };
const CALLS: [string, Record<string, unknown>][] = [
  ['get_daily_briefing', { date: '2027-01-01' }],
  ['get_sleep', day],
  ['get_daily_summaries', day],
  ['get_heart_rate', { date: '2027-01-01' }],
  ['get_hrv', day],
  ['get_heart_rate_zones', {}],
  ['list_activities', day],
  ['get_activity', { activity_id: 123 }],
  ['get_body_metrics', day],
];

describe('location', () => {
  it('never leaves the server in any tool when everything else is ticked', async () => {
    const { call, tools } = await connect(ALL.filter((s) => s !== 'location'));
    expect((await tools()).sort()).toEqual(CALLS.map(([n]) => n).sort());
    for (const [name, args] of CALLS) {
      const { text, isError } = await call(name, args);
      expect(isError, name).toBe(false);
      // Coordinates, place names, titles, notes, altitude, time zone, and UTC times.
      expect(text, name).not.toMatch(/SECRET|37\.81|144\.96|31\.7|58\.3|44\.9|19:30|11:45|coordinates|altitude/);
    }
  });

  it('is included when ticked', async () => {
    const { call } = await connect(ALL);
    for (const r of [await call('list_activities', day), await call('get_activity', { activity_id: 123 })]) {
      expect(r.text).toContain('"start_coordinates":[-37.813611,144.963056]');
      expect(r.text).toContain('SECRET-Melbourne Running');
    }
  });

  it('grants nothing by itself', async () => {
    const { client } = await connect(['location']);
    await expect(client.listTools()).rejects.toThrow(); // no tools are registered at all
  });
});

describe('other categories', () => {
  it('drops fields nobody listed, even with everything ticked', async () => {
    const { call } = await connect(ALL);
    for (const [name, args] of CALLS) expect((await call(name, args)).text, name).not.toMatch(/UNLISTED|OWNER NAME|userProfile/);
  });

  it('activities alone has no heart rate, and no sleep or heart tools', async () => {
    const { call, tools } = await connect(['activities']);
    expect((await tools()).sort()).toEqual(['get_activity', 'get_daily_briefing', 'list_activities']);
    for (const [name, args] of CALLS.filter(([n]) => /activit|briefing/.test(n))) {
      expect((await call(name, args)).text).not.toMatch(/heart|hr_zone|stress|steps|sleep/);
    }
    expect((await call('get_sleep', day)).isError).toBe(true);
  });

  it('sleep alone has no heart rate or stress', async () => {
    const { call } = await connect(['sleep']);
    expect((await call('get_sleep', day)).text).not.toMatch(/heart|stress|spo2/);
  });

  it('Body Battery events do not reveal unshared sleep or exercise times', async () => {
    const { call } = await connect(['daily']);
    const { text } = await call('get_daily_summaries', day);
    expect(text).toContain('"steps"');
    expect(text).not.toMatch(/SLEEP|ACTIVITY|heart_rate|spo2/);
  });

  it('tells the agent what is not shared', async () => {
    const { client } = await connect(['sleep']);
    expect(client.getInstructions()).toMatch(/Not shared: .*Location/);
  });
});

describe('tool output', () => {
  it('formats sleep with local times, in either timestamp format', async () => {
    const { call } = await connect(ALL);
    const night = JSON.parse((await call('get_sleep', day)).text).nights[0];
    expect(night).toMatchObject({
      asleep_local: '2026-12-31T22:45',
      awake_local: '2027-01-01T06:15',
      sleep_duration: '7:00:00',
      recommended_bedtime: ['22:00', '22:30'],
      usual_sleep_window: ['22:45', '06:30'],
      naps: [{ start_local: '2027-01-01T14:00', duration: '0:20:00' }],
    });
  });

  it('buckets heart rate by local time', async () => {
    const { call } = await connect(['heart']);
    expect(JSON.parse((await call('get_heart_rate', { date: '2027-01-01' })).text).readings).toEqual([{ time_local: '06:30', avg: 130, max: 140 }]);
  });

  it('shows pace and heart rate for a run', async () => {
    const { call } = await connect(['activities', 'heart']);
    expect(JSON.parse((await call('list_activities', day)).text).activities[0]).toMatchObject({
      activity_id: 123, type: 'running', start_local: '2027-01-01T06:30', duration: '0:30:00', avg_pace: '6:00 /km', avg_heart_rate: 151, time_in_hr_zone: { z2: '0:10:00' },
    });
  });

  it('keeps durations exact to the second', () => {
    const run = (duration: number) => projectActivityListItem({ duration }, new Set<Scope>(['activities'])).duration;
    expect(run(2400.931884765625)).toBe('0:40:01');
    expect(run(1967)).toBe('0:32:47');
    expect(run(3599.6)).toBe('1:00:00');
    expect(run(36_005)).toBe('10:00:05');
  });

  it('converts weights sent in grams', async () => {
    const { call } = await connect(['body']);
    expect(JSON.parse((await call('get_body_metrics', day)).text).weigh_ins).toEqual([{ date: '2027-01-01', weight_kg: 70.5 }]);
  });

  it('keeps the rest of the briefing when one part fails', async () => {
    const { call, garmin } = await connect(['sleep', 'activities']);
    garmin.failNext.push(500);
    const r = JSON.parse((await call('get_daily_briefing', { date: '2027-01-01' })).text);
    expect([r.sleep, r.activities].filter((s) => s.error)).toHaveLength(1);
    expect([r.sleep, r.activities].filter(Array.isArray)).toHaveLength(1);
  });

  it('rejects impossible dates and oversized ranges', async () => {
    const { call } = await connect(['sleep']);
    expect((await call('get_sleep', { start_date: '2027-02-30' })).isError).toBe(true);
    expect((await call('get_sleep', { start_date: '2026-01-01', end_date: '2027-01-01' })).text).toContain('31');
  });

  it('only ever sends GETs to Garmin, apart from the token exchange', async () => {
    const { call, garmin } = await connect(ALL);
    for (const [name, args] of CALLS) await call(name, args);
    expect(garmin.calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual(['/personalapitoken-service/personal-api/personal-api-key/token']);
  });
});
