import { addDays, startOfDay } from 'date-fns';
import { toISODate, todayISO } from './dates';
import type { DailyEntry, InjuryEntry, SessionEntry, V2Data } from './types';

/** Standard fallback-dato der tomme tidligere dager markeres oransje («mangler logging»). */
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

/** Tidligste registrerte dato på tvers av økter, skader og dagsregistreringer. */
export function earliestLoggedDate(data: V2Data): string | null {
  let min: string | null = null;
  for (const s of data.sessions) if (min === null || s.date < min) min = s.date;
  for (const i of data.injuries) if (min === null || i.date < min) min = i.date;
  for (const d of data.dailyEntries) if (min === null || d.date < min) min = d.date;
  return min;
}

/**
 * Utleder startdato for markering av manglende dager:
 * - Bruker `overrideStartDate` hvis satt (f.eks. i Innstillinger)
 * - Ellers tidligste registrerte dato i loggen
 * - Ellers `null` (ingen dager markeres som manglende for en helt ny bruker)
 */
export function deriveMissingStartDate(data: V2Data, overrideStartDate?: string): string | null {
  if (overrideStartDate && /^\d{4}-\d{2}-\d{2}$/.test(overrideStartDate)) {
    return overrideStartDate;
  }
  return earliestLoggedDate(data);
}

/** Returnerer hvilke påkrevde felter som mangler for at dagen skal være «fullført». */
export function getMissingFieldsForDay(
  date: string,
  sessionsForDay: SessionEntry[],
  daily: DailyEntry | undefined
): string[] {
  const missing: string[] = [];
  const hasActivityOrRest =
    sessionsForDay.length > 0 || isEffectiveRestDay(sessionsForDay, daily);
  if (!hasActivityOrRest) missing.push('økt eller hviledag');
  if (daily?.sleepScore == null) missing.push('søvnkvalitet');
  if (requiresSleepHours(date) && daily?.sleepHours == null) missing.push('søvnlengde (timer)');
  if (daily?.nutritionScore == null) missing.push('næringskvalitet');
  return missing;
}

/**
 * Beregner fullstendighetsstatus for én dato.
 * - future: dato etter i dag
 * - complete (grønn): søvnkvalitet + næringskvalitet + (≥ 1 økt eller hviledag)
 *   (+ søvnlengde i timer fra og med 2026-12-26)
 * - incomplete (oker): noe data er logget, men ikke komplett
 * - missing (oransje): tidligere dag >= missingStartDate helt uten data
 * - empty: tidligere dag < missingStartDate (eller ingen startdato) uten data, eller i dag uten data
 */
export function getDayStatus(
  date: string,
  sessionsForDay: SessionEntry[],
  injuriesForDay: InjuryEntry[],
  daily: DailyEntry | undefined,
  today: string = todayISO(),
  missingStartDate: string | null = MISSING_DAY_START_DATE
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
  if (missingStartDate !== null && date >= missingStartDate && date < today) return 'missing';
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
  today: string = todayISO(),
  missingStartDate: string | null = MISSING_DAY_START_DATE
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
        today,
        missingStartDate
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
 * Returnerer tidligere dager (ekskl. i dag) som trenger handling fra «Hjem»-siden (nyeste først):
 * - De siste `lookbackDays` tidligere dagene (fra og med `missingStartDate`) dersom status er 'incomplete' eller 'missing'
 */
export function getIncompleteActionDays(
  data: V2Data,
  lookbackDays = 3,
  now: Date = new Date(),
  missingStartDate: string | null = MISSING_DAY_START_DATE
): { date: string; status: 'incomplete' | 'missing' }[] {
  const todayDate = startOfDay(now);
  const today = toISODate(todayDate);
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const out: { date: string; status: 'incomplete' | 'missing' }[] = [];

  for (let i = 1; i <= lookbackDays; i++) {
    const iso = toISODate(addDays(todayDate, -i));
    if (missingStartDate !== null && iso < missingStartDate) break;
    const status = getDayStatus(
      iso,
      sessionsByDate.get(iso) ?? [],
      injuriesByDate.get(iso) ?? [],
      dailyByDate.get(iso),
      today,
      missingStartDate
    );
    if (status === 'incomplete' || status === 'missing') {
      out.push({ date: iso, status });
    }
  }
  return out;
}
