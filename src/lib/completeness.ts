import { addDays, startOfDay } from 'date-fns';
import { toISODate, todayISO } from './dates';
import type { DailyEntry, InjuryEntry, SessionEntry, V2Data } from './types';

/** Første dato der tomme tidligere dager markeres oransje («mangler logging»). */
export const MISSING_DAY_START_DATE = '2026-11-16';

/** Fra og med denne datoen kreves også søvnlengde (timer) for at en dag skal være «fullført». */
export const SLEEP_HOURS_REQUIRED_FROM = '2026-12-26';

export type DayStatus = 'complete' | 'incomplete' | 'missing' | 'empty' | 'future';

/**
 * En dag regnes kun som hviledag dersom `restDay === true` OG det ikke finnes noen økter
 * (sikring mot motstridende offline-synk mellom to enheter).
 */
export function isEffectiveRestDay(
  sessionsForDay: SessionEntry[],
  daily: DailyEntry | undefined
): boolean {
  return Boolean(daily?.restDay) && sessionsForDay.length === 0;
}

/**
 * Returnerer hvorvidt dagen krever søvnlengde (timer) for å være fullført.
 */
export function requiresSleepHours(date: string): boolean {
  return date >= SLEEP_HOURS_REQUIRED_FROM;
}

/**
 * Beregner fullstendighetsstatus for én dato.
 * - future: dato etter i dag
 * - complete (grønn): søvnkvalitet + næringskvalitet + (≥ 1 økt eller hviledag)
 *   (+ søvnlengde i timer fra og med 2026-12-26)
 * - incomplete (oker): noe data er logget, men ikke komplett
 * - missing (oransje): tidligere dag >= 2026-11-16 helt uten data
 * - empty: tidligere dag < 2026-11-16 uten data, eller i dag uten data
 */
export function getDayStatus(
  date: string,
  sessionsForDay: SessionEntry[],
  injuriesForDay: InjuryEntry[],
  daily: DailyEntry | undefined,
  today: string = todayISO()
): DayStatus {
  if (date > today) return 'future';

  const hasActivityOrRest =
    sessionsForDay.length > 0 || isEffectiveRestDay(sessionsForDay, daily);
  const hasSleepScore = daily?.sleepScore != null;
  const hasNutritionScore = daily?.nutritionScore != null;
  const hasSleepHours = daily?.sleepHours != null;
  const needsSleepHours = requiresSleepHours(date);

  if (
    hasActivityOrRest &&
    hasSleepScore &&
    hasNutritionScore &&
    (!needsSleepHours || hasSleepHours)
  ) {
    return 'complete';
  }

  const hasAnyData =
    sessionsForDay.length > 0 ||
    injuriesForDay.length > 0 ||
    Boolean(daily?.restDay) ||
    hasSleepScore ||
    hasNutritionScore ||
    hasSleepHours ||
    Boolean(daily?.note?.trim());

  if (hasAnyData) return 'incomplete';
  if (date >= MISSING_DAY_START_DATE && date < today) return 'missing';
  return 'empty';
}

/** Hjelper for å gruppere v2-data per dato. */
export function groupV2ByDate(data: V2Data): {
  sessionsByDate: Map<string, SessionEntry[]>;
  injuriesByDate: Map<string, InjuryEntry[]>;
  dailyByDate: Map<string, DailyEntry>;
} {
  const sessionsByDate = new Map<string, SessionEntry[]>();
  for (const s of data.sessions) {
    const list = sessionsByDate.get(s.date);
    if (list) list.push(s);
    else sessionsByDate.set(s.date, [s]);
  }
  const injuriesByDate = new Map<string, InjuryEntry[]>();
  for (const i of data.injuries) {
    const list = injuriesByDate.get(i.date);
    if (list) list.push(i);
    else injuriesByDate.set(i.date, [i]);
  }
  const dailyByDate = new Map<string, DailyEntry>();
  for (const d of data.dailyEntries) {
    dailyByDate.set(d.date, d);
  }
  return { sessionsByDate, injuriesByDate, dailyByDate };
}

/** Beregner statuskart for en liste datoer. */
export function getDayStatusMap(
  data: V2Data,
  dates: string[],
  today: string = todayISO()
): Map<string, DayStatus> {
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const map = new Map<string, DayStatus>();
  for (const date of dates) {
    map.set(
      date,
      getDayStatus(
        date,
        sessionsByDate.get(date) ?? [],
        injuriesByDate.get(date) ?? [],
        dailyByDate.get(date),
        today
      )
    );
  }
  return map;
}

/** Returnerer alle datoer (≤ i dag) som er merket som «complete». */
export function getCompleteDates(data: V2Data, today: string = todayISO()): string[] {
  const dates = new Set<string>();
  for (const s of data.sessions) if (s.date <= today) dates.add(s.date);
  for (const d of data.dailyEntries) if (d.date <= today) dates.add(d.date);
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  return Array.from(dates)
    .filter(
      (date) =>
        getDayStatus(
          date,
          sessionsByDate.get(date) ?? [],
          injuriesByDate.get(date) ?? [],
          dailyByDate.get(date),
          today
        ) === 'complete'
    )
    .sort();
}

/** True hvis dagen har minst én registrering (økt, skade eller dagsdata). */
export function hasAnyDayData(date: string, data: V2Data): boolean {
  if (data.sessions.some((s) => s.date === date)) return true;
  if (data.injuries.some((i) => i.date === date)) return true;
  const d = data.dailyEntries.find((x) => x.date === date);
  if (!d) return false;
  return (
    d.restDay ||
    d.sleepScore != null ||
    d.sleepHours != null ||
    d.nutritionScore != null ||
    Boolean(d.note?.trim())
  );
}

/**
 * Returnerer dager som trenger handling fra «Hjem»-siden (nyeste først):
 * - I dag dersom status ikke er 'complete'
 * - De siste `lookbackDays` dagene (fra og med 2026-11-16) dersom status er 'incomplete' eller 'missing'
 */
export function getIncompleteActionDays(
  data: V2Data,
  lookbackDays = 7,
  now: Date = new Date()
): { date: string; status: 'incomplete' | 'missing' | 'empty' }[] {
  const todayDate = startOfDay(now);
  const today = toISODate(todayDate);
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const out: { date: string; status: 'incomplete' | 'missing' | 'empty' }[] = [];

  for (let i = 0; i < lookbackDays; i++) {
    const iso = toISODate(addDays(todayDate, -i));
    if (i > 0 && iso < MISSING_DAY_START_DATE) break;
    const status = getDayStatus(
      iso,
      sessionsByDate.get(iso) ?? [],
      injuriesByDate.get(iso) ?? [],
      dailyByDate.get(iso),
      today
    );
    if (i === 0 && status !== 'complete' && status !== 'future') {
      out.push({ date: iso, status });
    } else if (i > 0 && (status === 'incomplete' || status === 'missing')) {
      out.push({ date: iso, status });
    }
  }
  return out;
}
