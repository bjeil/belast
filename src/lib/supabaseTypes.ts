import type { Category, DailyEntry, InjuryEntry, PainEntry, SessionEntry } from './types';

/** Supabase-rad for tabellen `belast.sessions`. */
export interface SessionRow {
  id: string; // uuid
  user_id: string;
  date: string; // yyyy-MM-dd
  activity: string;
  rpe: number; // 1–10
  duration_min: number | null;
  note: string | null;
  updated_at: string; // ISO
  deleted: boolean;
}

/** Supabase-rad for tabellen `belast.injuries`. */
export interface InjuryRow {
  id: string; // uuid
  user_id: string;
  date: string; // yyyy-MM-dd
  body_part: string;
  pain: number; // 1–10
  note: string | null;
  updated_at: string; // ISO
  deleted: boolean;
}

/** Supabase-rad for tabellen `belast.daily_entries`. */
export interface DailyEntryRow {
  id: string; // uuid
  user_id: string;
  date: string; // yyyy-MM-dd
  sleep_score: number | null;
  sleep_hours: number | null;
  nutrition_score: number | null;
  rest_day: boolean;
  note: string | null;
  updated_at: string; // ISO
  deleted: boolean;
}

/** Supabase-rad for dimensjonstabellen `belast.categories`. */
export interface CategoryRow {
  id: string; // uuid
  user_id: string;
  kind: 'activity' | 'body_part';
  key: string;
  label: string;
  sort_order: number;
  active: boolean;
  updated_at: string;
}

export function sessionToRow(session: SessionEntry, userId: string): SessionRow {
  return {
    id: session.id,
    user_id: userId,
    date: session.date,
    activity: session.activity,
    rpe: session.rpe,
    duration_min: session.durationMin ?? null,
    note: session.note?.trim() ? session.note : null,
    updated_at: session.updatedAt,
    deleted: false
  };
}

export function rowToSession(row: SessionRow): SessionEntry {
  return {
    id: row.id,
    date: row.date,
    activity: row.activity,
    rpe: row.rpe,
    durationMin: row.duration_min ?? undefined,
    note: row.note ?? undefined,
    updatedAt: row.updated_at
  };
}

export function injuryToRow(injury: InjuryEntry, userId: string): InjuryRow {
  return {
    id: injury.id,
    user_id: userId,
    date: injury.date,
    body_part: injury.bodyPart,
    pain: injury.pain,
    note: injury.note?.trim() ? injury.note : null,
    updated_at: injury.updatedAt,
    deleted: false
  };
}

export function rowToInjury(row: InjuryRow): InjuryEntry {
  return {
    id: row.id,
    date: row.date,
    bodyPart: row.body_part,
    pain: row.pain,
    note: row.note ?? undefined,
    updatedAt: row.updated_at
  };
}

export function dailyToRow(entry: DailyEntry, userId: string): DailyEntryRow {
  return {
    id: entry.id,
    user_id: userId,
    date: entry.date,
    sleep_score: entry.sleepScore ?? null,
    sleep_hours: entry.sleepHours ?? null,
    nutrition_score: entry.nutritionScore ?? null,
    rest_day: Boolean(entry.restDay),
    note: entry.note?.trim() ? entry.note : null,
    updated_at: entry.updatedAt,
    deleted: false
  };
}

export function rowToDaily(row: DailyEntryRow): DailyEntry {
  return {
    id: row.id,
    date: row.date,
    sleepScore: row.sleep_score ?? undefined,
    sleepHours: row.sleep_hours ?? undefined,
    nutritionScore: row.nutrition_score ?? undefined,
    restDay: Boolean(row.rest_day),
    note: row.note ?? undefined,
    updatedAt: row.updated_at
  };
}

export function categoryToRow(category: Category, userId: string): Omit<CategoryRow, 'id'> {
  return {
    user_id: userId,
    kind: category.kind,
    key: category.key,
    label: category.label,
    sort_order: category.sortOrder,
    active: category.active,
    updated_at: category.updatedAt
  };
}

export function rowToCategory(row: CategoryRow): Category {
  return {
    userId: row.user_id,
    kind: row.kind,
    key: row.key,
    label: row.label,
    sortOrder: row.sort_order,
    active: row.active,
    updatedAt: row.updated_at
  };
}

/**
 * Robust dyp-sammenligning av vilkårlige verdier (objekter, arrayer, primitiver).
 * Rekkefølgen på nøkler i objekter er irrelevant (Postgres jsonb sorterer alfabetisk).
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (k) =>
        Object.prototype.hasOwnProperty.call(b, k) &&
        deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    );
  }
  return false;
}

const normNote = (n?: string | null): string | null => (n && n.trim() ? n.trim() : null);

export function sameSessionContent(a: SessionEntry, b: SessionEntry): boolean {
  return (
    a.date === b.date &&
    a.activity === b.activity &&
    a.rpe === b.rpe &&
    (a.durationMin ?? null) === (b.durationMin ?? null) &&
    normNote(a.note) === normNote(b.note)
  );
}

export function sameInjuryContent(a: InjuryEntry, b: InjuryEntry): boolean {
  return (
    a.date === b.date &&
    a.bodyPart === b.bodyPart &&
    a.pain === b.pain &&
    normNote(a.note) === normNote(b.note)
  );
}

export function sameDailyContent(a: DailyEntry, b: DailyEntry): boolean {
  return (
    a.date === b.date &&
    (a.sleepScore ?? null) === (b.sleepScore ?? null) &&
    (a.sleepHours ?? null) === (b.sleepHours ?? null) &&
    (a.nutritionScore ?? null) === (b.nutritionScore ?? null) &&
    Boolean(a.restDay) === Boolean(b.restDay) &&
    normNote(a.note) === normNote(b.note)
  );
}

export function sameCategoryContent(a: Category, b: Category): boolean {
  return (
    a.kind === b.kind &&
    a.key === b.key &&
    a.label === b.label &&
    a.sortOrder === b.sortOrder &&
    a.active === b.active
  );
}

/** Typesikker cast for pains fra legacy jsonb-backups (validerer struktur). */
export function parsePains(raw: unknown): PainEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (p): p is PainEntry =>
      !!p &&
      typeof p === 'object' &&
      typeof (p as PainEntry).bodyPart === 'string' &&
      typeof (p as PainEntry).level === 'number'
  );
}
