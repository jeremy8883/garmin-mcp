/** Fake Personal API. Shapes follow Garmin's published OpenAPI spec; values marked SECRET must never leak without `location`. */
const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;

const secretPlaces = {
  activityName: 'SECRET-Melbourne Running',
  description: 'SECRET ran past home',
  locationName: 'SECRET-Melbourne',
};
const secretCoords = {
  startLatitude: -37.813611,
  startLongitude: 144.963056,
  endLatitude: -37.813612,
  endLongitude: 144.963057,
  minElevation: 31.7,
  maxElevation: 58.3,
  avgElevation: 44.9,
  startTimeGMT: '2026-12-31 19:30:00',
};
const activity = {
  activityId: 123,
  activityType: { typeKey: 'running' },
  eventType: { typeKey: 'training' },
  ...secretPlaces,
  ...secretCoords,
  ownerFullName: 'OWNER NAME',
  startTimeLocal: '2027-01-01 06:30:00',
  duration: 1800,
  distance: 5000,
  averageSpeed: 2.7778,
  averageHR: 151,
  maxHR: 172,
  hrTimeInZone_2: 600,
  somethingGarminAddsLater: 'UNLISTED',
};

const routes: Record<string, unknown> = {
  '/sleep-service/sleep/dailySleepSummariesByDate': [
    {
      calendarDate: '2027-01-01',
      userProfilePK: 999,
      sleepStartTimestampLocal: Date.parse('2026-12-31T22:45:00Z'), // epoch ms form
      sleepEndTimestampLocal: '2027-01-01T06:15:00.000', // ISO form
      sleepStartTimestampGMT: '2026-12-31T11:45:00.000',
      sleepTimeSeconds: 25200,
      deepSleepSeconds: 5400,
      avgHeartRate: 49,
      avgSleepStress: 17,
      sleepScores: { overall: { value: 84, qualifierKey: 'GOOD' }, stress: { qualifierKey: 'FAIR' } },
      sleepNeed: { actual: 480, recommendedBedtimeStartMins: 1320, recommendedBedtimeEndMins: 1350 },
      sleepAlignment: { optimalSleepWindowStartMins: -75, optimalSleepWindowEndMins: 390 },
      dailyNapDTOS: [{ napTimeSec: 1200, napStartTimestampGMT: '2027-01-01T03:00:00', napStartTimeOffset: 660 }],
      userNote: 'UNLISTED',
    },
  ],
  '/usersummary-service/v2/dailysummaries': {
    data: [
      {
        calendarDate: '2027-01-01',
        movement: { steps: { value: 9000, goal: 8000 } },
        heartRate: { restingValue: 47 },
        stress: { avgLevel: 25 },
        bodyBattery: {
          maxValue: 90,
          activityEvents: [
            { eventType: 'SLEEP', eventStartTimeLocal: '2026-12-31T22:45:00' },
            { eventType: 'ACTIVITY', eventStartTimeLocal: '2027-01-01T06:30:00', activityName: 'SECRET-Melbourne Running' },
          ],
        },
        pulseOx: { avgValue: 96, avgAltitudeInMeters: 44.9 },
        jetLag: { tripName: 'SECRET trip to Tokyo' },
      },
    ],
  },
  '/hrv-service/hrv/daily/': { hrvSummaries: [{ calendarDate: '2027-01-01', lastNightAvg: 62, status: 'BALANCED' }] },
  '/activitylist-service/activities/search/activities': [activity],
  '/activity-service/activity/123': {
    activityId: 123,
    activityTypeDTO: { typeKey: 'running' },
    ...secretPlaces,
    timeZoneUnitDTO: { timeZone: 'SECRET/Melbourne' },
    metadataDTO: { lapCount: 5, activityImages: [{ url: 'SECRET' }] },
    summaryDTO: { ...secretCoords, startTimeLocal: '2027-01-01T06:30:00.0', duration: 1800, averageHR: 151 },
    splitSummaries: [{ ...secretCoords, splitType: 'INTERVAL_ACTIVE', duration: 300, averageHR: 160 }],
  },
  '/wellness-service/wellness/dailyHeartRate': {
    startTimestampGMT: { date: '2026-12-31T13:00:00.000' },
    startTimestampLocal: { date: '2027-01-01T00:00:00.000' },
    restingHeartRate: 47,
    heartRateValueDescriptors: [{ index: 0, key: 'timestamp' }, { index: 1, key: 'heartrate' }],
    heartRateValues: [
      [Date.parse('2026-12-31T19:30:00Z'), 120],
      [Date.parse('2026-12-31T19:32:00Z'), 140],
      [Date.parse('2026-12-31T19:34:00Z'), null],
    ],
  },
  '/weight-service/weight/all/': [{ calendarDate: '2027-01-01', weight: 70500 }],
};

export function fakeGarmin(opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const calls: { method: string; path: string; auth: string }[] = [];
  /** Queue statuses to return for the next data requests instead of real answers. */
  const failNext: number[] = [];
  let keyStatus = 200;
  const fetchImpl = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    calls.push({ method, path: url.pathname, auth: new Headers(init.headers).get('authorization') ?? '' });
    if (url.pathname.endsWith('/personal-api-key/token')) {
      return new Response(keyStatus === 200 ? jwt(Math.floor(now() / 1000) + 86_400) : 'SECRET detail', { status: keyStatus });
    }
    const status = failNext.shift();
    if (status) return new Response('SECRET detail', { status });
    const key = Object.keys(routes).find((r) => (r.endsWith('/') ? url.pathname.startsWith(r) : url.pathname === r));
    return key ? Response.json(routes[key]) : new Response(null, { status: 204 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, failNext, setKeyStatus: (s: number) => void (keyStatus = s) };
}
