import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { GarminError, type GarminClient } from '../garmin/client.ts';
import {
  list,
  projectActivity,
  projectActivityListItem,
  projectDaily,
  projectFitnessAge,
  projectHeartRate,
  projectHeartRateZones,
  projectHrv,
  projectSleep,
  projectVo2Max,
  projectWeights,
} from '../garmin/project.ts';
import { log } from '../log.ts';
import { SCOPES, type Scope } from '../scopes.ts';

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
/** Today in the server's time zone (TZ; Home Assistant sets it for add-ons). */
const today = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const dateSchema = z
  .string()
  .refine((v) => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && addDays(v, 0) === v, 'Use a real date as YYYY-MM-DD');
const rangeSchema = {
  start_date: dateSchema.optional().describe('First day, YYYY-MM-DD. Default: 6 days before end_date'),
  end_date: dateSchema.optional().describe('Last day, inclusive. Default: today'),
};

function range(args: { start_date?: string; end_date?: string }, maxDays: number): { start: string; end: string } {
  const end = args.end_date ?? today();
  const start = args.start_date ?? addDays(end, -6);
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (days < 1) throw new GarminError('start_date is after end_date.');
  if (days > maxDays) throw new GarminError(`That is ${days} days; the most this tool can fetch at once is ${maxDays}. Split it into several calls.`);
  return { start, end };
}

const errorText = (err: unknown): string => {
  if (err instanceof GarminError) return err.message;
  log.error({ err }, 'tool failed');
  return 'Unexpected server error. Try again; if it keeps failing, tell the user.';
};

const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

function wrap<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<CallToolResult> => {
    try {
      return json(await fn(args));
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: errorText(err) }] };
    }
  };
}

/** Run several lookups at once. One failing (e.g. no data for that metric) doesn't lose the others. */
async function sections(parts: Record<string, (() => Promise<unknown>) | false>): Promise<Record<string, unknown>> {
  const wanted = Object.entries(parts).filter((p): p is [string, () => Promise<unknown>] => p[1] !== false);
  return Object.fromEntries(
    await Promise.all(wanted.map(async ([name, get]) => [name, await get().catch((err) => ({ error: errorText(err) }))] as const)),
  );
}

/** Tools are only registered if their data category was ticked, and every result goes through garmin/project.ts. */
export function createMcpServer(garmin: GarminClient, scopes: ReadonlySet<Scope>): McpServer {
  const names = (ids: Scope[]) => ids.map((s) => SCOPES[s].label).join(', ') || 'none';
  const all = Object.keys(SCOPES) as Scope[];
  const server = new McpServer(
    { name: 'garmin-mcp', version: '1.0.0' },
    {
      instructions:
        "Read-only access to the user's own Garmin data. For a daily check-in start with get_daily_briefing; for trends and schedules use the range tools. " +
        'All times are local to the user. Durations are h:mm:ss. Missing fields mean Garmin has no data, or the user does not share it. ' +
        `The user shares: ${names(all.filter((s) => scopes.has(s)))}. Not shared: ${names(all.filter((s) => !scopes.has(s)))}. ` +
        'Respect that choice; to change it they have to reconnect this server and tick different boxes.',
    },
  );
  const annotations = { readOnlyHint: true, openWorldHint: true };

  const sleep = async (start: string, end: string) =>
    list(await garmin.get('/sleep-service/sleep/dailySleepSummariesByDate', { startDate: start, endDate: end })).map((s) => projectSleep(s, scopes));
  const daily = async (start: string, end: string) => {
    const raw = (await garmin.get('/usersummary-service/v2/dailysummaries', { startDate: start, endDate: end })) as { data?: unknown } | null;
    return list(raw?.data).map((d) => projectDaily(d, scopes));
  };
  const hrv = async (start: string, end: string) => projectHrv(await garmin.get(`/hrv-service/hrv/daily/${start}/${end}`));
  const activities = async (start: string, end: string, page: { limit: number; offset: number; type?: string }) =>
    list(
      await garmin.get('/activitylist-service/activities/search/activities', {
        startDate: start,
        endDate: end,
        start: page.offset,
        limit: page.limit,
        activityType: page.type,
      }),
    ).map((a) => projectActivityListItem(a, scopes));

  if (scopes.has('sleep') || scopes.has('heart') || scopes.has('daily') || scopes.has('activities')) {
    server.registerTool(
      'get_daily_briefing',
      {
        title: 'Daily briefing',
        description:
          'Everything needed for a daily check-in, in one call: the night that ended on this date (and its HRV), plus daily totals and activities for this date and the day before.',
        inputSchema: { date: dateSchema.optional().describe('YYYY-MM-DD. Default: today') },
        annotations,
      },
      wrap(async ({ date = today() }) => {
        const before = addDays(date, -1);
        return {
          date,
          ...(await sections({
            sleep: scopes.has('sleep') && (() => sleep(date, date)),
            hrv: scopes.has('heart') && (() => hrv(date, date)),
            days: (scopes.has('daily') || scopes.has('heart')) && (() => daily(before, date)),
            activities: scopes.has('activities') && (() => activities(before, date, { limit: 50, offset: 0 })),
          })),
        };
      }),
    );
  }

  if (scopes.has('sleep')) {
    server.registerTool(
      'get_sleep',
      {
        title: 'Sleep',
        description:
          'Sleep per night over a date range (max 31 days): bed and wake times, stages, scores, sleep need and naps. Each night is filed under the date it ended.',
        inputSchema: rangeSchema,
        annotations,
      },
      wrap(async (args) => {
        const { start, end } = range(args, 31);
        return { start_date: start, end_date: end, nights: await sleep(start, end) };
      }),
    );
  }

  if (scopes.has('daily') || scopes.has('heart')) {
    server.registerTool(
      'get_daily_summaries',
      {
        title: 'Daily summaries',
        description:
          'Totals per day over a date range (max 31 days), depending on what is shared: steps, calories, intensity minutes, stress, Body Battery, hydration, resting heart rate, respiration, blood oxygen.',
        inputSchema: rangeSchema,
        annotations,
      },
      wrap(async (args) => {
        const { start, end } = range(args, 31);
        return { start_date: start, end_date: end, days: await daily(start, end) };
      }),
    );
  }

  if (scopes.has('heart')) {
    server.registerTool(
      'get_heart_rate',
      {
        title: 'Heart rate through the day',
        description: 'Heart rate over one day, averaged into time buckets. For resting heart rate over many days use get_daily_summaries.',
        inputSchema: {
          date: dateSchema.optional().describe('YYYY-MM-DD. Default: today'),
          bucket_minutes: z.number().int().min(2).max(240).default(30).describe('Smaller buckets mean more detail and a longer response'),
        },
        annotations,
      },
      wrap(async ({ date = today(), bucket_minutes }) => ({
        ...projectHeartRate(await garmin.get('/wellness-service/wellness/dailyHeartRate', { date }), bucket_minutes),
        date,
      })),
    );
    server.registerTool(
      'get_hrv',
      {
        title: 'Heart rate variability',
        description: 'Overnight HRV per day over a date range (max 31 days), with weekly average, status and the balanced range.',
        inputSchema: rangeSchema,
        annotations,
      },
      wrap(async (args) => {
        const { start, end } = range(args, 31);
        return { start_date: start, end_date: end, nights: await hrv(start, end) };
      }),
    );
    server.registerTool(
      'get_heart_rate_zones',
      { title: 'Heart rate zones', description: 'The configured heart rate zones per sport.', annotations },
      wrap(async () => ({ zones: projectHeartRateZones(await garmin.get('/biometric-service/heartRateZones/v2')) })),
    );
  }

  if (scopes.has('activities')) {
    server.registerTool(
      'list_activities',
      {
        title: 'List activities',
        description:
          'Recorded workouts in a date range, newest first: type, local start time, duration, distance, pace, training effect. Use this to see when and how often the user exercises.',
        inputSchema: {
          ...rangeSchema,
          activity_type: z
            .string()
            .regex(/^[a-z0-9_]+$/)
            .optional()
            .describe('Parent type key such as running, cycling or swimming'),
          limit: z.number().int().min(1).max(100).default(30),
          offset: z.number().int().min(0).default(0),
        },
        annotations,
      },
      wrap(async ({ start_date, end_date, activity_type, limit, offset }) => {
        const { start, end } = range({ start_date, end_date }, 366);
        const found = await activities(start, end, { limit, offset, type: activity_type });
        return { start_date: start, end_date: end, activities: found, next_offset: found.length === limit ? offset + limit : undefined };
      }),
    );
    server.registerTool(
      'get_activity',
      {
        title: 'Activity details',
        description: 'One activity in more detail, including perceived effort and split summaries.',
        inputSchema: { activity_id: z.number().int().positive().describe('From list_activities') },
        annotations,
      },
      wrap(async ({ activity_id }) => projectActivity(await garmin.get(`/activity-service/activity/${activity_id}`), scopes)),
    );
  }

  if (scopes.has('body')) {
    server.registerTool(
      'get_body_metrics',
      {
        title: 'Body and fitness',
        description: 'Weigh-ins and VO2 max over a date range (max 364 days), plus the latest fitness age as of the end date.',
        inputSchema: rangeSchema,
        annotations,
      },
      wrap(async (args) => {
        const { start, end } = range(args, 364);
        return {
          start_date: start,
          end_date: end,
          ...(await sections({
            weigh_ins: async () => projectWeights(await garmin.get(`/weight-service/weight/all/${start}/${end}`)),
            vo2_max: async () => projectVo2Max(await garmin.get(`/metrics-service/metrics/maxmet/daily/${start}/${end}`)),
            fitness_age: async () => projectFitnessAge(await garmin.get(`/fitnessage-service/fitnessage/v2/${end}`)),
          })),
        };
      }),
    );
  }

  return server;
}
