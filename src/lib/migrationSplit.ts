import { REST_DAY, type DailyEntry, type DayEntry, type InjuryEntry, type SessionEntry } from './types';

export interface SplitActivityResult {
  activity: string;
  rpe: number;
  durationMin?: number;
  flags: string[];
}

const FIXED_DURATIONS: Record<string, number> = {
  trening_hana: 90,
  trening_akademi: 90,
  kamp_hana: 70,
  kamp_akademi: 70,
  styrketrening: 60,
  gym: 60
};

const KAMP_OR_TRENING = new Set(['trening_hana', 'trening_akademi', 'kamp_hana', 'kamp_akademi']);

const LEFTOVER_PRIORITY = [
  'gym',
  'styrketrening',
  'kamp_hana',
  'kamp_akademi',
  'trening_hana',
  'trening_akademi'
];

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Deterministisk UUID-format fra vilkårlig nøkkel (ren JS, synkron).
 * Brukes ved import av eldre v1–v3 backups slik at gjentatt import ikke gir duplikater.
 */
export function deterministicUuid(seed: string): string {
  const hash = (s: string, init: number): number => {
    let h = init >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };
  const h1 = hash(seed, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = hash(seed + ':2', 0x9e3779b9).toString(16).padStart(8, '0');
  const h3 = hash(seed + ':3', 0x85ebca6b).toString(16).padStart(8, '0');
  const h4 = hash(seed + ':4', 0xc2b2ae35).toString(16).padStart(8, '0');
  const hex = `${h1}${h2}${h3}${h4}`;
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * TypeScript-speil av Postgres-funksjonen `belast.split_day_activities`.
 * Brukes til import av eldre v1–v3 JSON-backups og enhetstesting av migreringsreglene.
 */
export function splitDayActivities(
  activities: string[],
  load: number | null,
  durationMin?: number
): SplitActivityResult[] {
  const uniqueActs: string[] = [];
  for (const a of activities ?? []) {
    if (!a || !a.trim() || a === REST_DAY) continue;
    if (!uniqueActs.includes(a)) uniqueActs.push(a);
  }

  if (uniqueActs.length === 0) return [];

  const baseLoad = load ?? 5;

  if (uniqueActs.length === 1) {
    const flags: string[] = [];
    if (load == null) flags.push('null_load_defaulted');
    const clampedRpe = clamp(baseLoad, 1, 10);
    if (clampedRpe !== baseLoad) flags.push('rpe_clamped');
    return [{
      activity: uniqueActs[0],
      rpe: clampedRpe,
      durationMin: durationMin ?? undefined,
      flags
    }];
  }

  const hasKampTrening = uniqueActs.some((a) => KAMP_OR_TRENING.has(a));
  const absorber = uniqueActs.includes('egentrening')
    ? 'egentrening'
    : uniqueActs.find((a) => !(a in FIXED_DURATIONS)) ?? null;

  let fixedSum = 0;
  for (const a of uniqueActs) {
    if (a in FIXED_DURATIONS) fixedSum += FIXED_DURATIONS[a];
  }

  let remaining = 0;
  const baseFlags: string[] = [];
  if (durationMin == null) {
    remaining = 0;
    baseFlags.push('null_duration');
  } else if (fixedSum > durationMin) {
    remaining = 0;
    baseFlags.push('fixed_exceeds_duration');
  } else {
    remaining = durationMin - fixedSum;
  }

  let reassignTarget: string | null = null;
  if (absorber === null && remaining > 0) {
    reassignTarget = LEFTOVER_PRIORITY.find((k) => uniqueActs.includes(k)) ?? null;
  }

  return uniqueActs.map((act) => {
    const flags = [...baseFlags];
    if (load == null) flags.push('null_load_defaulted');

    let dur: number;
    if (act in FIXED_DURATIONS) dur = FIXED_DURATIONS[act];
    else if (act === absorber) dur = remaining;
    else dur = 0;

    if (reassignTarget !== null && act === reassignTarget) {
      dur += remaining;
      flags.push('leftover_reassigned');
    }

    let rawRpe: number;
    if (KAMP_OR_TRENING.has(act)) rawRpe = baseLoad;
    else if (act === 'styrketrening') rawRpe = baseLoad - (hasKampTrening ? 2 : 0);
    else if (act === 'gym') rawRpe = baseLoad - 2 - (hasKampTrening ? 2 : 0);
    else rawRpe = baseLoad - (hasKampTrening ? 2 : 0);

    const rpe = clamp(rawRpe, 1, 10);
    if (rpe !== rawRpe) flags.push('rpe_clamped');

    return { activity: act, rpe, durationMin: dur, flags };
  });
}

/**
 * Konverterer én gammel DayEntry (v1–v3) til v2-entiteter (sessions, injuries, dailyEntry).
 */
export function convertLegacyDayEntry(
  entry: DayEntry,
  idGen: () => string = makeUuid
): { sessions: SessionEntry[]; injuries: InjuryEntry[]; dailyEntry: DailyEntry } {
  const split = splitDayActivities(entry.activities, entry.load, entry.durationMin);
  const isRest = split.length === 0;

  const dailyEntry: DailyEntry = {
    id: idGen(),
    date: entry.date,
    sleepScore: entry.sleepScore,
    sleepHours: undefined,
    nutritionScore: entry.nutritionScore,
    restDay: isRest,
    note: entry.note,
    updatedAt: entry.updatedAt
  };

  const sessions: SessionEntry[] = split.map((s) => ({
    id: idGen(),
    date: entry.date,
    activity: s.activity,
    rpe: s.rpe,
    durationMin: s.durationMin,
    note: undefined,
    updatedAt: entry.updatedAt
  }));

  const injuries: InjuryEntry[] = (entry.pains ?? [])
    .filter((p) => p && typeof p.bodyPart === 'string' && typeof p.level === 'number')
    .map((p) => ({
      id: idGen(),
      date: entry.date,
      bodyPart: p.bodyPart,
      pain: clamp(Math.round(p.level), 1, 10),
      note: p.note || undefined,
      updatedAt: entry.updatedAt
    }));

  return { sessions, injuries, dailyEntry };
}

export { makeUuid };
