import type { Scope } from '../scopes.ts';

/**
 * Turns raw Garmin responses into what the agent sees. This is the privacy boundary:
 *
 * - Output is built field by field from an allowlist. Never spread or return a raw Garmin object:
 *   a field nobody listed here (including ones Garmin adds later) must not get out.
 * - A field that belongs to another category is wrapped in `when(scope, ...)`.
 * - `location` covers more than coordinates: activity titles ("Melbourne Running"), free-text notes,
 *   place names and absolute altitude. Times are local without an offset, because a UTC time next to
 *   a local one gives away the time zone.
 */
type Raw = Record<string, unknown>;
type Scopes = ReadonlySet<Scope>;

const obj = (v: unknown): Raw => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
export const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(obj) : []);
const rows = (v: unknown): unknown[][] => (Array.isArray(v) ? v.filter((r): r is unknown[] => Array.isArray(r)) : []);

const num = (v: unknown, digits = 1): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : undefined;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
/** Seconds → "h:mm:ss", to the nearest second. Always three parts, so it can't be misread as h:mm or mm:ss. */
const hms = (seconds: unknown): string | undefined => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const t = Math.round(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(t / 3600)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}`;
};
const msHms = (ms: unknown) => (typeof ms === 'number' ? hms(ms / 1000) : undefined);
/** Documented as kilograms, but Garmin has historically sent grams. Nobody weighs over 1000 kg. */
const kg = (v: unknown) => (typeof v === 'number' ? num(v > 1000 ? v / 1000 : v, 2) : undefined);

/** Minutes relative to midnight (may be negative) → "HH:MM". */
const clock = (m: unknown): string | undefined => {
  if (typeof m !== 'number') return undefined;
  const t = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/** Epoch ms, an ISO string, or Garmin's {date} wrapper → epoch ms, reading the wall-clock part as if it were UTC. */
function wallMs(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (/^\d{12,}$/.test(v)) return Number(v);
    const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)/.exec(v);
    return m ? Date.parse(`${m[1]}T${m[2]}Z`) : undefined;
  }
  return v && typeof v === 'object' && 'date' in v ? wallMs((v as Raw).date) : undefined;
}
/** A local timestamp as "YYYY-MM-DDTHH:MM", with no offset. */
const local = (v: unknown): string | undefined => {
  const ms = wallMs(v);
  return ms === undefined ? undefined : new Date(ms).toISOString().slice(0, 16);
};
const shift = (gmt: unknown, offsetMs: number): string | undefined => {
  const ms = wallMs(gmt);
  return ms === undefined ? undefined : local(ms + offsetMs);
};

/** Drop undefined, null, and empty objects/arrays so the agent isn't fed noise. */
export function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(compact).filter((v) => !isEmpty(v)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .map(([k, v]) => [k, compact(v)])
        .filter(([, v]) => !isEmpty(v)),
    ) as T;
  }
  return value;
}
const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'object' && Object.keys(v as object).length === 0);

const gate =
  (scopes: Scopes) =>
  <T>(scope: Scope, make: () => T): T | undefined =>
    scopes.has(scope) ? make() : undefined;

export function projectSleep(raw: unknown, scopes: Scopes) {
  const s = obj(raw);
  const when = gate(scopes);
  const scores = Object.entries(obj(s.sleepScores)).filter(([name]) => {
    if (/stress/i.test(name)) return scopes.has('daily');
    if (/heart|hr|resp|spo2|oxygen|breath/i.test(name)) return scopes.has('heart');
    return true;
  });
  const need = obj(s.sleepNeed);
  const align = obj(s.sleepAlignment);
  return compact({
    date: str(s.calendarDate),
    asleep_local: local(s.sleepStartTimestampLocal),
    awake_local: local(s.sleepEndTimestampLocal),
    sleep_duration: hms(s.sleepTimeSeconds),
    deep_duration: hms(s.deepSleepSeconds),
    light_duration: hms(s.lightSleepSeconds),
    rem_duration: hms(s.remSleepSeconds),
    awake_duration: hms(s.awakeSleepSeconds),
    awake_count: num(s.awakeCount),
    scores: Object.fromEntries(scores.map(([k, v]) => [k, { value: num(obj(v).value), rating: str(obj(v).qualifierKey) }])),
    sleep_need_minutes: num(need.actual),
    recommended_bedtime: compact([clock(need.recommendedBedtimeStartMins), clock(need.recommendedBedtimeEndMins)]),
    usual_sleep_window: compact([clock(align.optimalSleepWindowStartMins), clock(align.optimalSleepWindowEndMins)]),
    alignment: str(align.status),
    nap_duration: hms(s.napTimeSeconds),
    naps: list(s.dailyNapDTOS).map((n) => {
      const offset = (v: unknown) => (typeof v === 'number' ? v * 60_000 : undefined);
      const start = offset(n.napStartTimeOffset);
      const end = offset(n.napEndTimeOffset);
      return {
        start_local: start === undefined ? undefined : shift(n.napStartTimestampGMT, start),
        end_local: end === undefined ? undefined : shift(n.napEndTimestampGMT, end),
        duration: hms(n.napTimeSec),
      };
    }),
    ...when('heart', () => ({
      avg_heart_rate: num(s.avgHeartRate),
      avg_spo2: num(s.averageSpO2Value),
      lowest_spo2: num(s.lowestSpO2Value),
      avg_respiration: num(s.averageRespirationValue),
      breathing_disruptions: str(s.breathingDisruptionSeverity),
    })),
    ...when('daily', () => ({ avg_stress: num(s.avgSleepStress) })),
  });
}

export function projectDaily(raw: unknown, scopes: Scopes) {
  const d = obj(raw);
  const when = gate(scopes);
  const move = obj(d.movement);
  const movement = (v: unknown) => ({ value: num(obj(v).value), goal: num(obj(v).goal) });
  const cal = obj(d.calories);
  const int = obj(d.intensityMinutes);
  const stress = obj(d.stress);
  const bb = obj(d.bodyBattery);
  const water = obj(d.hydration);
  const hr = obj(d.heartRate);
  const resp = obj(d.respiration);
  const ox = obj(d.pulseOx);
  return compact({
    date: str(d.calendarDate),
    ...when('daily', () => ({
      steps: { ...movement(move.steps), distance_m: num(obj(move.steps).distanceInMeters) },
      wheelchair_pushes: movement(move.pushes),
      floors_climbed: movement(move.floorsAscended),
      calories: { active: num(cal.burnedActive), resting: num(cal.burnedResting), total: num(cal.burnedTotal) },
      intensity_minutes: { moderate: num(int.moderate), vigorous: num(int.vigorous), weekly_goal: num(int.goal) },
      stress: {
        avg: num(stress.avgLevel),
        max: num(stress.maxLevel),
        rest_duration: msHms(stress.restDurationInMillis),
        low_duration: msHms(stress.lowStressDurationInMillis),
        medium_duration: msHms(stress.mediumStressDurationInMillis),
        high_duration: msHms(stress.highStressDurationInMillis),
      },
      body_battery: {
        highest: num(bb.maxValue),
        lowest: num(bb.minValue),
        charged: num(bb.chargedValue),
        drained: num(bb.drainedValue),
        latest: num(bb.latestValue),
        // Events say when you slept or exercised, so each kind also needs its own category.
        events: list(bb.activityEvents)
          .filter((e) => {
            if (e.eventType === 'SLEEP' || e.eventType === 'NAP') return scopes.has('sleep');
            if (e.eventType === 'STRESS' || e.eventType === 'RECOVERY') return true;
            return scopes.has('activities');
          })
          .map((e) => ({
            type: str(e.eventType),
            start_local: local(e.eventStartTimeLocal),
            duration: msHms(e.durationInMillis),
            impact: num(e.bodyBatteryImpact),
          })),
      },
      hydration_ml: { consumed: num(water.consumedInFractionalMl), goal: num(water.goalInFractionalMl) ?? num(water.goalInMl) },
    })),
    ...when('heart', () => ({
      heart_rate: { resting: num(hr.restingValue), min: num(hr.minValue), max: num(hr.maxValue), alerts: num(hr.alertCount) },
      respiration: { avg: num(resp.avgValue), min: num(resp.minValue), max: num(resp.maxValue) },
      spo2: { avg: num(ox.avgValue), min: num(ox.minValue) },
    })),
  });
}

/** Needs `heart`. Readings come every couple of minutes; average them into buckets. */
export function projectHeartRate(raw: unknown, bucketMinutes: number) {
  const d = obj(raw);
  const columns = list(d.heartRateValueDescriptors);
  const column = (key: string, fallback: number) => {
    const found = columns.find((c) => str(c.key)?.toLowerCase() === key)?.index;
    return typeof found === 'number' ? found : fallback;
  };
  const timeCol = column('timestamp', 0);
  const hrCol = column('heartrate', 1);
  const startGmt = wallMs(d.startTimestampGMT);
  const startLocal = wallMs(d.startTimestampLocal);
  const buckets = new Map<number, number[]>();
  if (startGmt !== undefined) {
    // Without a local start, rely on the reporting day starting at local midnight.
    const midnight = startLocal === undefined ? 0 : (startLocal % 86_400_000) / 60_000;
    for (const row of rows(d.heartRateValues)) {
      const t = wallMs(row[timeCol]);
      const bpm = row[hrCol];
      if (t === undefined || typeof bpm !== 'number' || bpm <= 0) continue;
      const bucket = Math.floor((midnight + (t - startGmt) / 60_000) / bucketMinutes) * bucketMinutes;
      buckets.set(bucket, [...(buckets.get(bucket) ?? []), bpm]);
    }
  }
  const day = d.calendarDate;
  return compact({
    date: str(day)?.slice(0, 10) ?? str(obj(day).localDate),
    resting: num(d.restingHeartRate),
    resting_7_day_avg: num(d.lastSevenDaysAvgRestingHeartRate),
    min: num(d.minHeartRate),
    max: num(d.maxHeartRate),
    readings: [...buckets]
      .sort(([a], [b]) => a - b)
      .map(([m, v]) => ({ time_local: clock(m), avg: num(v.reduce((a, b) => a + b, 0) / v.length, 0), max: Math.max(...v) })),
  });
}

/** Needs `heart`. */
export function projectHeartRateZones(raw: unknown) {
  return compact(
    list(raw).map((z) => ({
      sport: str(z.sport),
      method: str(z.trainingMethod),
      max_heart_rate: num(z.maxHeartRateUsed),
      resting_heart_rate: num(z.restingHeartRateUsed),
      lactate_threshold: num(z.lactateThresholdHeartRateUsed),
      zone_floors: [z.zone1Floor, z.zone2Floor, z.zone3Floor, z.zone4Floor, z.zone5Floor].map((v) => num(v)),
    })),
  );
}

/** Needs `heart`. */
export function projectHrv(raw: unknown) {
  return compact(
    list(obj(raw).hrvSummaries).map((h) => ({
      date: str(h.calendarDate),
      last_night_avg: num(h.lastNightAvg),
      last_night_5min_high: num(h.lastNight5MinHigh),
      weekly_avg: num(h.weeklyAvg),
      status: str(h.status),
      balanced_range: [num(obj(h.baseline).balancedLow), num(obj(h.baseline).balancedUpper)],
    })),
  );
}

const pace = (type: string | undefined, metresPerSecond: unknown): string | undefined => {
  if (!type || !/run|walk|hik/i.test(type) || typeof metresPerSecond !== 'number' || metresPerSecond <= 0) return undefined;
  const s = Math.round(1000 / metresPerSecond);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} /km`;
};

/** Measurements shared by list items, activity details and splits. Garmin names some of them differently in each. */
function measurements(m: Raw, type: string | undefined, scopes: Scopes) {
  const when = gate(scopes);
  return {
    start_local: local(m.startTimeLocal),
    duration: hms(m.duration),
    moving_duration: hms(m.movingDuration),
    elapsed_duration: hms(m.elapsedDuration),
    distance_m: num(m.distance),
    avg_speed_mps: num(m.averageSpeed, 2),
    max_speed_mps: num(m.maxSpeed, 2),
    avg_pace: pace(type, m.averageSpeed),
    elevation_gain_m: num(m.elevationGain),
    elevation_loss_m: num(m.elevationLoss),
    calories: num(m.calories),
    steps: num(m.steps),
    avg_cadence: num(
      m.averageRunningCadenceInStepsPerMinute ?? m.averageRunCadence ?? m.averageBikingCadenceInRevPerMinute ?? m.averageBikeCadence,
    ),
    avg_power_w: num(m.avgPower ?? m.averagePower),
    normalized_power_w: num(m.normPower ?? m.normalizedPower),
    aerobic_training_effect: num(m.aerobicTrainingEffect ?? m.trainingEffect),
    anaerobic_training_effect: num(m.anaerobicTrainingEffect),
    training_effect_label: str(m.trainingEffectLabel),
    training_load: num(m.activityTrainingLoad),
    moderate_intensity_minutes: num(m.moderateIntensityMinutes),
    vigorous_intensity_minutes: num(m.vigorousIntensityMinutes),
    sets: num(m.activeSets),
    reps: num(m.totalReps),
    ...when('heart', () => ({
      avg_heart_rate: num(m.averageHR),
      max_heart_rate: num(m.maxHR),
      min_heart_rate: num(m.minHR),
      recovery_heart_rate: num(m.recoveryHeartRate),
      time_in_hr_zone: compact(
        Object.fromEntries([1, 2, 3, 4, 5].map((z) => [`z${z}`, hms(m[`hrTimeInZone_${z}`])])),
      ),
      avg_respiration: num(m.avgRespirationRate),
    })),
    ...when('daily', () => ({ avg_stress: num(m.avgStress), body_battery_change: num(m.differenceBodyBattery) })),
    ...when('location', () => ({
      start_coordinates: compact([num(m.startLatitude, 6), num(m.startLongitude, 6)]),
      end_coordinates: compact([num(m.endLatitude, 6), num(m.endLongitude, 6)]),
      min_altitude_m: num(m.minElevation),
      max_altitude_m: num(m.maxElevation),
    })),
  };
}

const places = (a: Raw, scopes: Scopes) =>
  gate(scopes)('location', () => ({ title: str(a.activityName), notes: str(a.description), place: str(a.locationName) }));

/** An item from the activity search. Needs `activities`. */
export function projectActivityListItem(raw: unknown, scopes: Scopes) {
  const a = obj(raw);
  const type = str(obj(a.activityType).typeKey);
  return compact({
    activity_id: num(a.activityId, 0),
    type,
    event: str(obj(a.eventType).typeKey),
    ...places(a, scopes),
    ...measurements(a, type, scopes),
    personal_record: a.isPR === true || a.pr === true ? true : undefined,
    exercises: list(a.summarizedExerciseSets).map((e) => ({
      exercise: str(e.subCategory) ?? str(e.category),
      sets: num(e.sets),
      reps: num(e.reps),
      max_weight_kg: typeof e.maxWeight === 'number' && e.maxWeight > 0 ? num(e.maxWeight / 1000) : undefined,
    })),
  });
}

/** One activity in detail. Needs `activities`. */
export function projectActivity(raw: unknown, scopes: Scopes) {
  const a = obj(raw);
  const type = str(obj(a.activityTypeDTO).typeKey);
  const s = obj(a.summaryDTO);
  const meta = obj(a.metadataDTO);
  return compact({
    activity_id: num(a.activityId, 0),
    type,
    event: str(obj(a.eventTypeDTO).typeKey),
    ...places(a, scopes),
    ...measurements(s, type, scopes),
    perceived_effort: num(s.directWorkoutRpe),
    feel: num(s.directWorkoutFeel),
    personal_record: meta.personalRecord === true ? true : undefined,
    laps: num(meta.lapCount),
    child_activity_ids: Array.isArray(meta.childIds) ? meta.childIds.map((id) => num(id, 0)) : undefined,
    splits: list(a.splitSummaries).map((sp) => ({ split_type: str(sp.splitType), count: num(sp.noOfSplits), ...measurements(sp, type, scopes) })),
  });
}

/** Needs `body`. */
export function projectWeights(raw: unknown) {
  return compact(
    list(raw).map((w) => ({
      date: str(w.calendarDate),
      weight_kg: kg(w.weight),
      bmi: num(w.bmi),
      body_fat_percent: num(w.bodyFat),
      body_water_percent: num(w.bodyWater),
      muscle_mass_kg: kg(w.muscleMass),
      bone_mass_kg: kg(w.boneMass),
      visceral_fat: num(w.visceralFat),
      metabolic_age: num(w.metabolicAge),
    })),
  );
}

/** Needs `body`. */
export function projectVo2Max(raw: unknown) {
  return compact(
    list(raw).flatMap((r) =>
      ['generic', 'cycling', 'rowing'].map((sport) => {
        const v = obj(r[sport]);
        const value = num(v.vo2MaxPreciseValue) ?? num(v.vo2MaxValue);
        return value === undefined ? undefined : { date: str(v.calendarDate), sport: sport === 'generic' ? 'running/general' : sport, vo2_max: value };
      }),
    ),
  );
}

/** Needs `body`. */
export function projectFitnessAge(raw: unknown) {
  const f = Array.isArray(raw) ? obj(raw[0]) : obj(raw);
  return compact({
    fitness_age: num(f.fitnessAge),
    actual_age: num(f.chronologicalAge),
    achievable_fitness_age: num(f.achievableFitnessAge),
    updated: str(f.lastUpdated)?.slice(0, 10),
  });
}
