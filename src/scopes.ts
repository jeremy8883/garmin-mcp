/**
 * The data categories you can share, each a separate checkbox on the sign-in page. These are the
 * OAuth scopes stored with a client's tokens, and src/garmin/project.ts only outputs fields whose
 * category was ticked.
 */
export const SCOPES = {
  sleep: { label: 'Sleep', detail: 'Bed and wake times, sleep stages, sleep score, naps' },
  heart: { label: 'Heart and breathing', detail: 'Heart rate, HRV, heart rate zones, blood oxygen, respiration' },
  daily: { label: 'Daily wellness', detail: 'Steps, calories, intensity minutes, stress, Body Battery, hydration' },
  activities: { label: 'Activities', detail: 'When you exercised, what type, duration, distance, pace, training load. No places.' },
  body: { label: 'Body and fitness', detail: 'Weight, body composition, VO2 max, fitness age' },
  location: {
    label: 'Location',
    detail: 'Start and end GPS coordinates, place names, altitude, and activity titles and notes (which often name places). Needs Activities.',
  },
} as const;

export type Scope = keyof typeof SCOPES;

/** Keep only known scopes, so anything unrecognised grants nothing. */
export function parseScopes(values: readonly string[]): ReadonlySet<Scope> {
  return new Set((Object.keys(SCOPES) as Scope[]).filter((s) => values.includes(s)));
}
