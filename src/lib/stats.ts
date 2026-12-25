import { addDays, differenceInCalendarDays, startOfDay } from 'date-fns';
import { REST_DAY, type ActivityType, type BodyPart, type DayEntry } from './types';
import {
  entriesInWindow,
  toISODate,
  todayISO,
  windowDays,
  parseDay,
  weekdayIndex,
  weekStartISO,
  WEEKDAY_LABELS_SHORT
} from './dates';
import { READINESS_CONFIG } from './readinessConfig';

export interface WindowStats {
  days: number; // antall dager i vinduet
  activeDays: number; // dager med registrert økt (ikke hviledag/ingen)
  totalSessions: number; // sum alle aktiviteter (multi-select teller flere)
  byType: Record<ActivityType, number>; // nøkkel = kategorinøkkel (dynamisk)
  totalLoad: number; // sum belastning over aktive dager
  avgLoad: number; // snitt belastning per aktiv dag
  maxLoad: number;
  maxLoadDay?: string;
  totalDurationMin: number;
  totalPain: number; // sum av alle smertenivåer
  avgPainPerDay: number; // snitt smerte per dag i vinduet (0 der ingen smerte)
  daysWithPain: number; // dager med minst én smerteregistrering
  highPainDays: number; // dager med smerte >= 6
  painByBodyPart: Record<BodyPart, { count: number; totalLevel: number; maxLevel: number }>;
  avgPainPerActiveDay: number;
  avgSleepScore: number | null; // snitt søvnscore (null = ingen registrert)
  avgNutritionScore: number | null; // snitt næringsscore (null = ingen registrert)
}

function emptyWindowStats(days: number): WindowStats {
  return {
    days,
    activeDays: 0,
    totalSessions: 0,
    byType: {},
    totalLoad: 0,
    avgLoad: 0,
    maxLoad: 0,
    totalDurationMin: 0,
    totalPain: 0,
    avgPainPerDay: 0,
    daysWithPain: 0,
    highPainDays: 0,
    painByBodyPart: {},
    avgPainPerActiveDay: 0,
    avgSleepScore: null,
    avgNutritionScore: null
  };
}

export const isRestDay = (e: DayEntry): boolean =>
  e.activities.length === 0 || (e.activities.length === 1 && e.activities[0] === REST_DAY);

/** Statistikk for et gitt tidsvindu. */
export function computeWindowStats(
  entries: DayEntry[],
  window: 7 | 30 | 90 | 'all',
  now: Date = new Date()
): WindowStats {
  const inWindow = entriesInWindow(entries, window, now) as DayEntry[];
  const days = windowDays(window, entries, now).length;
  const stats = emptyWindowStats(days);

  for (const e of inWindow) {
    if (!isRestDay(e)) {
      stats.activeDays++;
      stats.totalLoad += e.load ?? 0;
      stats.totalDurationMin += e.durationMin ?? 0;
      if (e.load != null && e.load > stats.maxLoad) {
        stats.maxLoad = e.load;
        stats.maxLoadDay = e.date;
      }
      for (const a of e.activities) stats.byType[a] = (stats.byType[a] ?? 0) + 1;
      stats.totalSessions += e.activities.length;
    }
    const dayPain = e.pains.reduce((s, p) => s + p.level, 0);
    stats.totalPain += dayPain;
    if (e.pains.length > 0) {
      stats.daysWithPain++;
      if (e.pains.some((p) => p.level >= 6)) stats.highPainDays++;
    }
    for (const p of e.pains) {
      const agg = stats.painByBodyPart[p.bodyPart] ?? { count: 0, totalLevel: 0, maxLevel: 0 };
      agg.count++;
      agg.totalLevel += p.level;
      agg.maxLevel = Math.max(agg.maxLevel, p.level);
      stats.painByBodyPart[p.bodyPart] = agg;
    }
  }

  stats.avgLoad = stats.activeDays > 0 ? stats.totalLoad / stats.activeDays : 0;
  stats.avgPainPerDay = days > 0 ? stats.totalPain / days : 0;
  stats.avgPainPerActiveDay = stats.activeDays > 0 ? stats.totalPain / stats.activeDays : 0;

  const sleepValues = inWindow.map((e) => e.sleepScore).filter((v): v is number => v != null);
  const nutritionValues = inWindow.map((e) => e.nutritionScore).filter((v): v is number => v != null);
  stats.avgSleepScore = sleepValues.length > 0
    ? sleepValues.reduce((s, v) => s + v, 0) / sleepValues.length
    : null;
  stats.avgNutritionScore = nutritionValues.length > 0
    ? nutritionValues.reduce((s, v) => s + v, 0) / nutritionValues.length
    : null;
  return stats;
}

/**
 * Akutt:kronisk forhold (ACWR) på belastning.
 * Akutt = snitt daglig belastning siste 7 dager.
 * Kronisk = snitt daglig belastning de 28 foregående dagene (dag 8-35 bakover).
 * Returnerer null dersom det ikke finnes nok kronisk data.
 */
export function computeACWR(
  entries: DayEntry[],
  now: Date = new Date()
): { acute: number; chronic: number; ratio: number | null } {
  const byDate = new Map(entries.map((e) => [e.date, isRestDay(e) ? 0 : (e.load ?? 0)]));
  const today = startOfDay(now);

  const avgOver = (offsets: number[]): number | null => {
    let sum = 0;
    let n = 0;
    for (const off of offsets) {
      const d = toISODate(addDays(today, -off));
      sum += byDate.get(d) ?? 0;
      n++;
    }
    return n > 0 ? sum / n : null;
  };

  const acute = avgOver([0, 1, 2, 3, 4, 5, 6]);
  const chronic = avgOver(Array.from({ length: 28 }, (_, i) => 7 + i));

  const ratio =
    acute !== null && chronic !== null && chronic > 0 ? acute / chronic : null;
  return { acute: acute ?? 0, chronic: chronic ?? 0, ratio };
}

export type AcwrZone = 'low' | 'sweet' | 'high' | 'danger' | 'unknown';

export function acwrZone(ratio: number | null): AcwrZone {
  if (ratio === null) return 'unknown';
  if (ratio < 0.8) return 'low';
  if (ratio <= 1.3) return 'sweet';
  if (ratio <= 1.5) return 'high';
  return 'danger';
}

export const ACWR_ZONE_LABELS: Record<AcwrZone, string> = {
  unknown: 'Mangler data',
  low: 'Lav belastning',
  sweet: 'Grønn sone (0,8–1,3)',
  high: 'Gul sone (1,3–1,5)',
  danger: 'Rød sone (>1,5)'
};

export interface DailyPoint {
  date: string;
  load: number;
  pain: number;
  durationMin: number; // treningstid i minutter (0 på hvile/ikke registrert)
  sleepScore: number; // 0 = ikke registrert
  nutritionScore: number; // 0 = ikke registrert
}

/** Daglig serie for trendlinje: dato + belastning + smerte + varighet. */
export function dailyLoadSeries(
  entries: DayEntry[],
  days: number,
  now: Date = new Date()
): DailyPoint[] {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  const today = startOfDay(now);
  const series: DailyPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = toISODate(addDays(today, -i));
    const e = byDate.get(iso);
    series.push({
      date: iso,
      load: e && !isRestDay(e) ? (e.load ?? 0) : 0,
      pain: e ? e.pains.reduce((s, p) => s + p.level, 0) : 0,
      durationMin: e && !isRestDay(e) ? e.durationMin ?? 0 : 0,
      sleepScore: e?.sleepScore ?? 0,
      nutritionScore: e?.nutritionScore ?? 0
    });
  }
  return series;
}

/** Ukentlig oppsummering (for søylediagram): uke-start + total belastning. */
export function weeklyLoadSeries(
  entries: DayEntry[],
  weeks: number,
  now: Date = new Date()
): { weekStart: string; totalLoad: number; sessions: number; totalDurationMin: number }[] {
  const today = startOfDay(now);
  const start = addDays(today, -((weeks - 1) * 7));
  const firstMonday = addDays(start, -((start.getDay() + 6) % 7));
  const buckets = new Map<string, { totalLoad: number; sessions: number; totalDurationMin: number }>();
  for (let i = 0; i < weeks; i++) {
    buckets.set(toISODate(addDays(firstMonday, i * 7)), { totalLoad: 0, sessions: 0, totalDurationMin: 0 });
  }
  for (const e of entries) {
    const d = parseDay(e.date);
    if (d < start || d > today) continue;
    if (isRestDay(e)) continue;
    const monday = toISODate(addDays(d, -((d.getDay() + 6) % 7)));
    const b = buckets.get(monday);
    if (b) {
      b.totalLoad += e.load ?? 0;
      b.sessions += e.activities.length;
      b.totalDurationMin += e.durationMin ?? 0;
    }
  }
  return Array.from(buckets.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([weekStart, v]) => ({ weekStart, ...v }));
}

export interface WeeklyPoint {
  weekStart: string;
  load: number; // snitt belastning per dag i uka (0 på hvile/ikke registrert)
  pain: number; // snitt smerte (sum nivå) per dag i uka
  durationMin: number; // sum treningstid i minutter
  sleepScore: number; // snitt søvnscore per dag i uka (0 = ikke registrert)
  nutritionScore: number; // snitt næringsscore per dag i uka (0 = ikke registrert)
}

/**
 * Ukentlig trend for lange vindu (f.eks. 90 dager): belastning og smerte som
 * snitt per dag, varighet som sum. Uker starter på mandag. Dager uten
 * registrering teller som 0 (og trekker snittet ned), i likhet med dagsserien.
 */
export function weeklyTrendSeries(
  entries: DayEntry[],
  days: number,
  now: Date = new Date()
): WeeklyPoint[] {
  const daily = dailyLoadSeries(entries, days, now);
  const weeks = Math.ceil(days / 7);
  const out: WeeklyPoint[] = [];
  for (let w = 0; w < weeks; w++) {
    const slice = daily.slice(w * 7, w * 7 + 7);
    if (slice.length === 0) break;
    const monday = toISODate(addDays(parseDay(slice[0].date), -((parseDay(slice[0].date).getDay() + 6) % 7)));
    out.push({
      weekStart: monday,
      load: slice.reduce((s, d) => s + d.load, 0) / slice.length,
      pain: slice.reduce((s, d) => s + d.pain, 0) / slice.length,
      durationMin: slice.reduce((s, d) => s + d.durationMin, 0),
      sleepScore: slice.reduce((s, d) => s + d.sleepScore, 0) / slice.length,
      nutritionScore: slice.reduce((s, d) => s + d.nutritionScore, 0) / slice.length
    });
  }
  return out;
}

/** Kalender-heatmap: alle dager i vinduet med belastning 0-10. */
export function heatmapData(
  entries: DayEntry[],
  window: 7 | 30 | 90 | 'all',
  now: Date = new Date()
): { date: string; load: number; hasPain: boolean }[] {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  return windowDays(window, entries, now).map((iso) => {
    const e = byDate.get(iso);
    return {
      date: iso,
      load: e && !isRestDay(e) ? (e.load ?? 0) : 0,
      hasPain: !!e && e.pains.length > 0
    };
  });
}

/** Sammenheng belastning vs smerte per dag (scatter). */
export function loadVsPain(entries: DayEntry[], days: number, now: Date = new Date()): { date: string; load: number; pain: number }[] {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  const today = startOfDay(now);
  const out: { date: string; load: number; pain: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = toISODate(addDays(today, -i));
    const e = byDate.get(iso);
    if (!e || isRestDay(e)) continue;
    out.push({
      date: iso,
      load: e.load ?? 0,
      pain: e.pains.reduce((s, p) => s + p.level, 0)
    });
  }
  return out;
}

/** Antall sammenhengende dager bakover i tid med smerte >= terskel. */
export function consecutiveHighPainDays(entries: DayEntry[], threshold = 6, now: Date = new Date()): number {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  let count = 0;
  let cursor = startOfDay(now);
  for (let i = 0; i < 365; i++) {
    const e = byDate.get(toISODate(cursor));
    if (e && e.pains.some((p) => p.level >= threshold)) {
      count++;
      cursor = addDays(cursor, -1);
    } else {
      break;
    }
  }
  return count;
}

/** Prosentvis endring i total belastning mellom to like lange perioder. */
export function loadChangePercent(entries: DayEntry[], window: 7 | 30 | 90, now: Date = new Date()): number | null {
  const today = startOfDay(now);
  const sum = (fromOffset: number, toOffset: number): number => {
    let total = 0;
    const byDate = new Map(entries.map((e) => [e.date, e]));
    for (let off = fromOffset; off <= toOffset; off++) {
      const e = byDate.get(toISODate(addDays(today, -off)));
      if (e && !isRestDay(e)) total += e.load ?? 0;
    }
    return total;
  };
  const current = sum(0, window - 1);
  const previous = sum(window, 2 * window - 1);
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

export interface LogTableRow {
  date: string; // yyyy-MM-dd
  weekday: string; // man, tir, ons, tor, fre, lør, søn
  durationHours: number | null; // null = ikke loggført (ikke treningstid 0)
  load: number | null; // null = ikke loggført
  pain: number; // sum smertenivåer (0 = ingen smerte)
  hasPain: boolean;
  sleepScore: number | null; // null = ikke registrert
  nutritionScore: number | null; // null = ikke registrert
  logged: boolean; // false = dag uten registrering
}

/**
 * Rader for loggtabellen: alle datoer de siste `days` dagene (inkl. i dag),
 * nyeste først. Dager uten registrering tas med med null-verdier.
 */
export function logTableRows(entries: DayEntry[], days = 90, now: Date = new Date()): LogTableRow[] {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  const today = startOfDay(now);
  const rows: LogTableRow[] = [];
  for (let i = 0; i < days; i++) {
    const iso = toISODate(addDays(today, -i));
    const e = byDate.get(iso);
    const pain = e ? e.pains.reduce((s, p) => s + p.level, 0) : 0;
    rows.push({
      date: iso,
      weekday: WEEKDAY_LABELS_SHORT[weekdayIndex(iso)],
      durationHours: e && e.durationMin ? e.durationMin / 60 : null,
      load: e && !isRestDay(e) ? e.load : null,
      pain,
      hasPain: !!e && e.pains.length > 0,
      sleepScore: e?.sleepScore ?? null,
      nutritionScore: e?.nutritionScore ?? null,
      logged: !!e
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Goldilocks-statistikk (Hjem & Statistikk) – basert på dags-RPE × minutter (AU)
// ---------------------------------------------------------------------------

export type RagStatus = 'green' | 'amber' | 'red' | 'low' | 'unknown';

/** Intern dagsbelastning i AU (Arbitrary Units) = dags-RPE × varighet i minutter. */
export function dayLoadAU(e: DayEntry): number {
  if (isRestDay(e)) return 0;
  if (e.load == null || !e.durationMin || e.durationMin <= 0) return 0;
  return e.load * e.durationMin;
}

/** ACWR-sone basert på sentral konfigurasjon (≥ 1,5 = rød høy risiko). */
export function acwrZoneAU(ratio: number | null): AcwrZone {
  if (ratio === null) return 'unknown';
  if (ratio < READINESS_CONFIG.acwr.lowMax) return 'low';
  if (ratio <= READINESS_CONFIG.acwr.sweetMax) return 'sweet';
  if (ratio < READINESS_CONFIG.acwr.redMin) return 'high';
  return 'danger';
}

export const ACWR_AU_ZONE_LABELS: Record<AcwrZone, string> = {
  unknown: 'Mangler historikk',
  low: 'Lav belastning (<0,8)',
  sweet: 'Grønn sone (0,8–1,3)',
  high: 'Gul advarsel (1,3–1,5)',
  danger: 'Høy belastning (≥1,5)'
};

/**
 * Akutt:kronisk forhold (ACWR) i AU (dags-RPE × minutter).
 * Akutt = sum AU siste 7 dager.
 * Kronisk = ukesnitt AU over de 4 foregående ukene (dag 8–35 bakover, dvs. sum / 4).
 */
export function computeAUACWR(
  entries: DayEntry[],
  now: Date = new Date()
): { acute: number; chronic: number; ratio: number | null; zone: AcwrZone } {
  const byDate = new Map(entries.map((e) => [e.date, dayLoadAU(e)]));
  const today = startOfDay(now);

  let acute = 0;
  for (let off = 0; off < 7; off++) {
    acute += byDate.get(toISODate(addDays(today, -off))) ?? 0;
  }

  let chronicTotal = 0;
  for (let off = 7; off < 35; off++) {
    chronicTotal += byDate.get(toISODate(addDays(today, -off))) ?? 0;
  }
  const chronic = chronicTotal / 4;
  const ratio = chronic > 0 ? acute / chronic : null;
  return { acute, chronic, ratio, zone: acwrZoneAU(ratio) };
}

export interface WeeklyLoadACWRPoint {
  weekStart: string; // mandag (yyyy-MM-dd)
  weeklyLoadAU: number; // ukentlig sum AU
  chronicLoadAU: number | null; // 4-ukers rullerende snitt (de 4 foregående ukene)
  acwr: number | null;
  zone: AcwrZone;
  totalDurationMin: number;
  sessions: number;
  activeDays: number;
  /** Hjelpefelt for skyggelagte ACWR-bånd i grafen (basert på chronicLoadAU). */
  bandLow: number; // 0 → 0,8 × kronisk (usynlig bunn)
  bandSweet: number; // 0,8 → 1,3 × kronisk (grønn sone)
  bandAmber: number; // 1,3 → 1,5 × kronisk (gul advarsel)
}

/**
 * Ukentlig belastning (AU) mot 4-ukers rullerende kronisk snitt + ACWR-bånd.
 * Uker følger norsk standard (mandag–søndag), siste uke er inneværende uke.
 */
export function weeklyLoadACWRSeries(
  entries: DayEntry[],
  weeks = 8,
  now: Date = new Date()
): WeeklyLoadACWRPoint[] {
  const today = startOfDay(now);
  const currentMonday = parseDay(weekStartISO(toISODate(today)));
  // Hent 4 ekstra uker bakover for å kunne beregne kronisk snitt fra første synlige uke
  const totalWeeks = weeks + 4;
  const firstMonday = addDays(currentMonday, -(totalWeeks - 1) * 7);

  const buckets = new Map<
    string,
    { weeklyLoadAU: number; totalDurationMin: number; sessions: number; activeDays: number }
  >();
  const orderedMondays: string[] = [];
  for (let i = 0; i < totalWeeks; i++) {
    const monday = toISODate(addDays(firstMonday, i * 7));
    orderedMondays.push(monday);
    buckets.set(monday, { weeklyLoadAU: 0, totalDurationMin: 0, sessions: 0, activeDays: 0 });
  }

  for (const e of entries) {
    const d = parseDay(e.date);
    if (d < firstMonday || d > today) continue;
    if (isRestDay(e)) continue;
    const monday = weekStartISO(e.date);
    const b = buckets.get(monday);
    if (!b) continue;
    b.weeklyLoadAU += dayLoadAU(e);
    b.totalDurationMin += e.durationMin ?? 0;
    b.sessions += e.activities.length;
    b.activeDays += 1;
  }

  const out: WeeklyLoadACWRPoint[] = [];
  for (let i = 4; i < totalWeeks; i++) {
    const monday = orderedMondays[i];
    const current = buckets.get(monday)!;
    let prevSum = 0;
    for (let k = 1; k <= 4; k++) {
      prevSum += buckets.get(orderedMondays[i - k])!.weeklyLoadAU;
    }
    const chronicLoadAU = prevSum > 0 ? prevSum / 4 : null;
    const acwr = chronicLoadAU !== null && chronicLoadAU > 0 ? current.weeklyLoadAU / chronicLoadAU : null;
    const bandLow = chronicLoadAU !== null ? Math.round(chronicLoadAU * READINESS_CONFIG.acwr.lowMax) : 0;
    const bandSweet =
      chronicLoadAU !== null
        ? Math.round(chronicLoadAU * (READINESS_CONFIG.acwr.sweetMax - READINESS_CONFIG.acwr.lowMax))
        : 0;
    const bandAmber =
      chronicLoadAU !== null
        ? Math.round(chronicLoadAU * (READINESS_CONFIG.acwr.redMin - READINESS_CONFIG.acwr.sweetMax))
        : 0;
    out.push({
      weekStart: monday,
      weeklyLoadAU: Math.round(current.weeklyLoadAU),
      chronicLoadAU: chronicLoadAU !== null ? Math.round(chronicLoadAU) : null,
      acwr,
      zone: acwrZoneAU(acwr),
      totalDurationMin: current.totalDurationMin,
      sessions: current.sessions,
      activeDays: current.activeDays,
      bandLow,
      bandSweet,
      bandAmber
    });
  }
  return out;
}

export interface ReadinessFlag {
  status: RagStatus;
  valueLabel: string;
  detail: string;
}

export interface ReadinessSummary {
  level: 1 | 2;
  call: 'normal' | 'push' | 'modify' | 'recover';
  headline: string;
  advice: string;
  reasons: string[];
  sleep: ReadinessFlag & { avg7d: number | null; count: number };
  nutrition: ReadinessFlag & { avg7d: number | null; count: number };
  pain: ReadinessFlag & { max7d: number; daysWithPain7d: number; consecutiveHighDays: number };
  acwr: ReadinessFlag & { acute: number; chronic: number; ratio: number | null; zone: AcwrZone };
}

function scoreRag(avg: number | null, greenMin: number, amberMin: number): RagStatus {
  if (avg === null) return 'unknown';
  if (avg >= greenMin) return 'green';
  if (avg >= amberMin) return 'amber';
  return 'red';
}

/**
 * Goldilocks beredskaps- og restitusjonsstatus (Hjem-toppstripe).
 * Samler søvn (7d), næring (7d), smerte (7d) og ACWR (AU) til én konkret anbefaling:
 * Nivå 1 (tren som normalt / rom for å øke) eller Nivå 2 (tilpass belastning / prioriter restitusjon).
 */
export function computeReadiness(entries: DayEntry[], now: Date = new Date()): ReadinessSummary {
  const window = READINESS_CONFIG.rollingWindowDays;
  const recent = entriesInWindow(entries, window as 7, now) as DayEntry[];

  const sleepVals = recent.map((e) => e.sleepScore).filter((v): v is number => v != null);
  const sleepAvg = sleepVals.length > 0 ? sleepVals.reduce((s, v) => s + v, 0) / sleepVals.length : null;
  const sleepStatus = scoreRag(sleepAvg, READINESS_CONFIG.sleep.greenMin, READINESS_CONFIG.sleep.amberMin);

  const nutVals = recent.map((e) => e.nutritionScore).filter((v): v is number => v != null);
  const nutAvg = nutVals.length > 0 ? nutVals.reduce((s, v) => s + v, 0) / nutVals.length : null;
  const nutStatus = scoreRag(nutAvg, READINESS_CONFIG.nutrition.greenMin, READINESS_CONFIG.nutrition.amberMin);

  let maxPain7d = 0;
  let daysWithPain7d = 0;
  for (const e of recent) {
    if (e.pains.length > 0) {
      daysWithPain7d++;
      for (const p of e.pains) {
        if (p.level > maxPain7d) maxPain7d = p.level;
      }
    }
  }
  const consecHighPain = consecutiveHighPainDays(entries, READINESS_CONFIG.pain.redMin, now);
  const painStatus: RagStatus =
    maxPain7d >= READINESS_CONFIG.pain.redMin
      ? 'red'
      : maxPain7d >= READINESS_CONFIG.pain.amberMin
        ? 'amber'
        : 'green';

  const acwr = computeAUACWR(entries, now);
  const acwrStatus: RagStatus =
    acwr.zone === 'danger'
      ? 'red'
      : acwr.zone === 'high'
        ? 'amber'
        : acwr.zone === 'sweet'
          ? 'green'
          : acwr.zone === 'low'
            ? 'low'
            : 'unknown';

  const reasons: string[] = [];
  if (acwr.zone === 'danger') reasons.push(`ACWR ${acwr.ratio!.toFixed(2)} (≥ ${READINESS_CONFIG.acwr.redMin})`);
  else if (acwr.zone === 'high') reasons.push(`ACWR ${acwr.ratio!.toFixed(2)} (> ${READINESS_CONFIG.acwr.sweetMax})`);
  if (maxPain7d >= READINESS_CONFIG.pain.redMin) reasons.push(`Sterk smerte (${maxPain7d}/10)`);
  else if (maxPain7d >= READINESS_CONFIG.pain.level2Min || daysWithPain7d >= 2) {
    reasons.push(`Smerte registrert (${daysWithPain7d} ${daysWithPain7d === 1 ? 'dag' : 'dager'}, maks ${maxPain7d}/10)`);
  }
  if (sleepStatus === 'red') reasons.push(`Lav søvnkvalitet (${sleepAvg!.toFixed(1)}/10)`);
  if (nutStatus === 'red') reasons.push(`Lav næringskvalitet (${nutAvg!.toFixed(1)}/10)`);

  const hasRedAcwr = acwr.zone === 'danger';
  const hasAmberAcwr = acwr.zone === 'high';
  const hasRedPain = maxPain7d >= READINESS_CONFIG.pain.redMin;
  const hasLevel2Pain = maxPain7d >= READINESS_CONFIG.pain.level2Min || daysWithPain7d >= 2;
  const hasRedRecovery = sleepStatus === 'red' || nutStatus === 'red';

  let level: 1 | 2 = 1;
  let call: ReadinessSummary['call'] = 'normal';
  let headline = 'Tren som normalt';
  let advice = 'Belastning og restitusjon ser bra ut. Fortsett vanlig opplegg.';

  if (hasRedAcwr || hasRedPain || (hasRedRecovery && (hasAmberAcwr || hasLevel2Pain))) {
    level = 2;
    call = 'recover';
    headline = 'Ro ned og prioriter restitusjon';
    if (hasRedPain) {
      advice = 'Sterk smerte registrert. Reduser belastningen, unngå ekstraøkter og vurder prat med trener eller fysio.';
    } else if (hasRedAcwr) {
      advice = 'Belastningen har økt raskt mot 4-ukerssnittet. Kutt ekstra egentrening og prioriter søvn og næring.';
    } else {
      advice = 'Restitusjonen er lav samtidig som belastningen er høy. Legg inn roligere økt og fokuser på søvn og mat.';
    }
  } else if (hasAmberAcwr || hasLevel2Pain || hasRedRecovery) {
    level = 2;
    call = 'modify';
    headline = 'Tilpass belastning';
    if (hasAmberAcwr) {
      advice = 'ACWR over 1,3 – hold igjen på styrbare ekstraøkter (f.eks. egentrening) og følg med på restitusjon.';
    } else if (hasLevel2Pain) {
      advice = 'Smerte er loggført – juster volum eller intensitet ved behov og følg med på utviklingen.';
    } else {
      advice = 'Søvn eller næring har vært lav siste uke. Prioriter god restitusjon før harde økter.';
    }
  } else if (
    acwr.zone === 'low' &&
    painStatus === 'green' &&
    sleepStatus !== 'amber' &&
    nutStatus !== 'amber'
  ) {
    level = 1;
    call = 'push';
    headline = 'Rom for å øke / fylle på';
    advice = 'Lavere belastning enn vanlig (f.eks. rolig uke eller ferie) og god beredskap – fint rom for ekstra kvalitet.';
  }

  return {
    level,
    call,
    headline,
    advice,
    reasons,
    sleep: {
      avg7d: sleepAvg,
      count: sleepVals.length,
      status: sleepStatus,
      valueLabel: sleepAvg !== null ? sleepAvg.toFixed(1) : '–',
      detail: sleepAvg !== null ? `${sleepVals.length} dgr siste 7 d` : 'Ikke ført'
    },
    nutrition: {
      avg7d: nutAvg,
      count: nutVals.length,
      status: nutStatus,
      valueLabel: nutAvg !== null ? nutAvg.toFixed(1) : '–',
      detail: nutAvg !== null ? `${nutVals.length} dgr siste 7 d` : 'Ikke ført'
    },
    pain: {
      max7d: maxPain7d,
      daysWithPain7d,
      consecutiveHighDays: consecHighPain,
      status: painStatus,
      valueLabel: maxPain7d > 0 ? `Maks ${maxPain7d}` : 'Ingen',
      detail:
        daysWithPain7d > 0
          ? `${daysWithPain7d} ${daysWithPain7d === 1 ? 'dag' : 'dager'} siste 7 d`
          : 'Smertefri 7 d'
    },
    acwr: {
      ...acwr,
      status: acwrStatus,
      valueLabel: acwr.ratio !== null ? acwr.ratio.toFixed(2) : '–',
      detail: ACWR_AU_ZONE_LABELS[acwr.zone]
    }
  };
}

export interface RpeActivityPoint {
  date: string;
  rpe: number;
  durationMin: number;
  loadAU: number;
  activities: ActivityType[];
}

/**
 * RPE-trend over tid for en valgt aktivitetstype (eller alle aktive dager).
 * Bruker dags-RPE fra DayEntry (alle aktive dager der aktiviteten inngår).
 */
export function rpeByActivitySeries(
  entries: DayEntry[],
  activityKey: ActivityType | 'all',
  days = 60,
  now: Date = new Date()
): RpeActivityPoint[] {
  const cutoff = startOfDay(addDays(now, -(days - 1)));
  const today = startOfDay(now);
  return entries
    .filter((e) => {
      if (isRestDay(e) || e.load == null) return false;
      const d = parseDay(e.date);
      if (d < cutoff || d > today) return false;
      if (activityKey !== 'all' && !e.activities.includes(activityKey)) return false;
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({
      date: e.date,
      rpe: e.load!,
      durationMin: e.durationMin ?? 0,
      loadAU: dayLoadAU(e),
      activities: e.activities
    }));
}

export interface ActivityRpeSummary {
  key: ActivityType;
  count: number;
  avgRpe: number;
  maxRpe: number;
  avgDurationMin: number;
  totalLoadAU: number;
}

/** Oppsummering per aktivitetstype over siste `days` dager (for detaljvisning i Statistikk). */
export function activityRpeSummaries(
  entries: DayEntry[],
  days = 90,
  now: Date = new Date()
): ActivityRpeSummary[] {
  const cutoff = startOfDay(addDays(now, -(days - 1)));
  const today = startOfDay(now);
  const map = new Map<
    ActivityType,
    { count: number; rpeSum: number; rpeCount: number; maxRpe: number; durSum: number; durCount: number; auSum: number }
  >();

  for (const e of entries) {
    if (isRestDay(e)) continue;
    const d = parseDay(e.date);
    if (d < cutoff || d > today) continue;
    const au = dayLoadAU(e);
    for (const act of e.activities) {
      if (act === REST_DAY) continue;
      const cur = map.get(act) ?? {
        count: 0,
        rpeSum: 0,
        rpeCount: 0,
        maxRpe: 0,
        durSum: 0,
        durCount: 0,
        auSum: 0
      };
      cur.count += 1;
      if (e.load != null) {
        cur.rpeSum += e.load;
        cur.rpeCount += 1;
        cur.maxRpe = Math.max(cur.maxRpe, e.load);
      }
      if (e.durationMin != null && e.durationMin > 0) {
        cur.durSum += e.durationMin;
        cur.durCount += 1;
      }
      cur.auSum += au;
      map.set(act, cur);
    }
  }

  return Array.from(map.entries())
    .map(([key, v]) => ({
      key,
      count: v.count,
      avgRpe: v.rpeCount > 0 ? v.rpeSum / v.rpeCount : 0,
      maxRpe: v.maxRpe,
      avgDurationMin: v.durCount > 0 ? v.durSum / v.durCount : 0,
      totalLoadAU: Math.round(v.auSum)
    }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Antall timer trent siste 7 dager.
 * Ekskluderer i dag med mindre i dag allerede er loggført
 * (hvis i dag mangler: teller de 7 dagene som slutter i går).
 */
export function hoursTrainedLast7Days(
  entries: DayEntry[],
  now: Date = new Date()
): { hours: number; minutes: number; includesToday: boolean } {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  const today = startOfDay(now);
  const includesToday = byDate.has(todayISO(today));
  const endDay = includesToday ? today : addDays(today, -1);

  let minutes = 0;
  for (let i = 0; i < 7; i++) {
    const e = byDate.get(toISODate(addDays(endDay, -i)));
    if (e && !isRestDay(e)) {
      minutes += e.durationMin ?? 0;
    }
  }
  return { hours: minutes / 60, minutes, includesToday };
}

export interface DailyStats30Point {
  date: string;
  loadAU: number;
  rpe: number | null;
  durationMin: number;
  sleepScore: number | null;
  nutritionScore: number | null;
}

/** Daglig serie for siste 30 dager (AU-belastning, varighet, søvn, næring). */
export function dailyStats30Series(
  entries: DayEntry[],
  days = 30,
  now: Date = new Date()
): DailyStats30Point[] {
  const byDate = new Map(entries.map((e) => [e.date, e]));
  const today = startOfDay(now);
  const out: DailyStats30Point[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = toISODate(addDays(today, -i));
    const e = byDate.get(iso);
    out.push({
      date: iso,
      loadAU: e ? dayLoadAU(e) : 0,
      rpe: e && !isRestDay(e) ? e.load : null,
      durationMin: e && !isRestDay(e) ? e.durationMin ?? 0 : 0,
      sleepScore: e?.sleepScore ?? null,
      nutritionScore: e?.nutritionScore ?? null
    });
  }
  return out;
}

export { differenceInCalendarDays };
