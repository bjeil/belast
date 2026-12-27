import { addDays, differenceInCalendarDays, startOfDay } from 'date-fns';
import {
  type ActivityType,
  type BodyPart,
  type InjuryEntry,
  type SessionEntry,
  type V2Data
} from './types';
import {
  entriesInWindow,
  toISODate,
  todayISO,
  parseDay,
  weekdayIndex,
  weekStartISO,
  WEEKDAY_LABELS_SHORT
} from './dates';
import {
  getDayStatus,
  groupV2ByDate,
  hasAnyDayData,
  isEffectiveRestDay,
  type DayStatus
} from './completeness';
import { READINESS_CONFIG } from './readinessConfig';

export type AcwrZone = 'low' | 'sweet' | 'high' | 'danger' | 'unknown';
export type RagStatus = 'green' | 'amber' | 'red' | 'low' | 'unknown';

/** Intern belastning for én enkelt økt (sRPE = RPE × varighet i minutter, i AU). */
export function sessionLoadAU(s: SessionEntry): number {
  if (!s.durationMin || s.durationMin <= 0) return 0;
  return s.rpe * s.durationMin;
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
 * Akutt:kronisk forhold (ACWR) i AU basert på individuelle økter (sRPE = RPE × min).
 * Ekskluderer i dag dersom i dag verken har økter eller er markert som hviledag
 * (så morgendropp unngås — konsistent med søvn, næring og timer 7 d).
 * Krever minst `READINESS_CONFIG.acwr.minHistoryDays` dager siden første økt før
 * ACWR-ratio og varsler vises.
 */
export function computeAUACWR(
  sessions: SessionEntry[],
  now: Date = new Date(),
  options?: { includeTodayIfNoSessions?: boolean }
): {
  acute: number;
  chronic: number;
  ratio: number | null;
  zone: AcwrZone;
  insufficientHistory: boolean;
} {
  const byDate = new Map<string, number>();
  let earliestDate: string | null = null;
  for (const s of sessions) {
    byDate.set(s.date, (byDate.get(s.date) ?? 0) + sessionLoadAU(s));
    if (earliestDate === null || s.date < earliestDate) earliestDate = s.date;
  }

  const today = startOfDay(now);
  const todayStr = toISODate(today);
  const hasTodaySession = byDate.has(todayStr);
  const endDay =
    hasTodaySession || options?.includeTodayIfNoSessions ? today : addDays(today, -1);

  let acute = 0;
  for (let off = 0; off < 7; off++) {
    acute += byDate.get(toISODate(addDays(endDay, -off))) ?? 0;
  }

  let chronicTotal = 0;
  for (let off = 7; off < 35; off++) {
    chronicTotal += byDate.get(toISODate(addDays(endDay, -off))) ?? 0;
  }
  const chronic = chronicTotal / 4;

  const historyDays =
    earliestDate !== null ? differenceInCalendarDays(endDay, parseDay(earliestDate)) + 1 : 0;
  const insufficientHistory =
    chronic <= 0 || historyDays < READINESS_CONFIG.acwr.minHistoryDays;

  const ratio = insufficientHistory ? null : acute / chronic;
  return { acute, chronic, ratio, zone: acwrZoneAU(ratio), insufficientHistory };
}

export interface WeeklyLoadACWRPoint {
  weekStart: string; // mandag (yyyy-MM-dd)
  weeklyLoadAU: number; // ukentlig sum sRPE AU
  chronicLoadAU: number | null; // 4-ukers rullerende snitt (de 4 foregående ukene)
  acwr: number | null;
  zone: AcwrZone;
  totalDurationMin: number;
  sessions: number;
  activeDays: number;
  bandLow: number;
  bandSweet: number;
  bandAmber: number;
  isCurrentWeek: boolean;
}

/**
 * Ukentlig belastning (sRPE AU) mot 4-ukers rullerende kronisk snitt + ACWR-bånd.
 * Uker følger norsk standard (mandag–søndag), siste uke er inneværende uke.
 */
export function weeklyLoadACWRSeries(
  sessions: SessionEntry[],
  weeks = 8,
  now: Date = new Date()
): WeeklyLoadACWRPoint[] {
  const today = startOfDay(now);
  const currentMonday = parseDay(weekStartISO(toISODate(today)));
  const totalWeeks = weeks + 4;
  const firstMonday = addDays(currentMonday, -(totalWeeks - 1) * 7);

  const buckets = new Map<
    string,
    { weeklyLoadAU: number; totalDurationMin: number; sessions: number; activeDates: Set<string> }
  >();
  const orderedMondays: string[] = [];
  for (let i = 0; i < totalWeeks; i++) {
    const monday = toISODate(addDays(firstMonday, i * 7));
    orderedMondays.push(monday);
    buckets.set(monday, {
      weeklyLoadAU: 0,
      totalDurationMin: 0,
      sessions: 0,
      activeDates: new Set()
    });
  }

  for (const s of sessions) {
    const d = parseDay(s.date);
    if (d < firstMonday || d > today) continue;
    const monday = weekStartISO(s.date);
    const b = buckets.get(monday);
    if (!b) continue;
    b.weeklyLoadAU += sessionLoadAU(s);
    b.totalDurationMin += s.durationMin ?? 0;
    b.sessions += 1;
    b.activeDates.add(s.date);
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
    const acwr =
      chronicLoadAU !== null && chronicLoadAU > 0 ? current.weeklyLoadAU / chronicLoadAU : null;
    const bandLow =
      chronicLoadAU !== null ? Math.round(chronicLoadAU * READINESS_CONFIG.acwr.lowMax) : 0;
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
      activeDays: current.activeDates.size,
      bandLow,
      bandSweet,
      bandAmber,
      isCurrentWeek: i === totalWeeks - 1
    });
  }
  return out;
}

/** Antall sammenhengende dager bakover fra i dag med smerte >= terskel. */
export function consecutiveHighPainDays(
  injuries: InjuryEntry[],
  threshold = READINESS_CONFIG.pain.redMin,
  now: Date = new Date()
): number {
  const highDates = new Set<string>();
  for (const inj of injuries) {
    if (inj.pain >= threshold) highDates.add(inj.date);
  }
  let count = 0;
  let cursor = startOfDay(now);
  for (let i = 0; i < 365; i++) {
    if (highDates.has(toISODate(cursor))) {
      count++;
      cursor = addDays(cursor, -1);
    } else {
      break;
    }
  }
  return count;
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
  sleep: ReadinessFlag & {
    avg7d: number | null;
    avgHours7d: number | null;
    count: number;
    hoursCount: number;
  };
  nutrition: ReadinessFlag & { avg7d: number | null; count: number };
  pain: ReadinessFlag & { max7d: number; daysWithPain7d: number; consecutiveHighDays: number };
  acwr: ReadinessFlag & {
    acute: number;
    chronic: number;
    ratio: number | null;
    zone: AcwrZone;
    insufficientHistory: boolean;
  };
}

function scoreRag(avg: number | null, greenMin: number, amberMin: number): RagStatus {
  if (avg === null) return 'unknown';
  if (avg >= greenMin) return 'green';
  if (avg >= amberMin) return 'amber';
  return 'red';
}

function worstRag(a: RagStatus, b: RagStatus): RagStatus {
  const rank: Record<RagStatus, number> = {
    unknown: 0,
    low: 1,
    green: 1,
    amber: 2,
    red: 3
  };
  if (a === 'unknown') return b;
  if (b === 'unknown') return a;
  return rank[b] > rank[a] ? b : a;
}

function rollingDailyScores(
  dailyEntries: V2Data['dailyEntries'],
  field: 'sleepScore' | 'sleepHours' | 'nutritionScore',
  windowDaysCount: number,
  now: Date
): number[] {
  const today = startOfDay(now);
  const todayStr = toISODate(today);
  const hasToday = dailyEntries.some((e) => e.date === todayStr && e[field] != null);
  const endDay = hasToday ? today : addDays(today, -1);

  const windowDates = new Set<string>();
  for (let i = 0; i < windowDaysCount; i++) {
    windowDates.add(toISODate(addDays(endDay, -i)));
  }

  return dailyEntries
    .filter((e) => windowDates.has(e.date))
    .map((e) => e[field])
    .filter((v): v is number => v != null);
}

/**
 * Goldilocks beredskaps- og restitusjonsstatus (Hjem-toppstripe).
 * Leser søvn/næring (inkl. søvnlengde i timer) fra `dailyEntries`, smerte fra `injuries`
 * og ACWR fra `sessions`.
 */
export function computeReadiness(data: V2Data, now: Date = new Date()): ReadinessSummary {
  const window = READINESS_CONFIG.rollingWindowDays as 7;
  const recentInjuries = entriesInWindow(data.injuries, window, now) as InjuryEntry[];

  const sleepVals = rollingDailyScores(data.dailyEntries, 'sleepScore', window, now);
  const sleepAvg =
    sleepVals.length > 0 ? sleepVals.reduce((s, v) => s + v, 0) / sleepVals.length : null;
  const sleepScoreStatus = scoreRag(
    sleepAvg,
    READINESS_CONFIG.sleep.greenMin,
    READINESS_CONFIG.sleep.amberMin
  );

  const sleepHoursVals = rollingDailyScores(data.dailyEntries, 'sleepHours', window, now);
  const sleepHoursAvg =
    sleepHoursVals.length > 0
      ? sleepHoursVals.reduce((s, v) => s + v, 0) / sleepHoursVals.length
      : null;
  const sleepHoursStatus = scoreRag(
    sleepHoursAvg,
    READINESS_CONFIG.sleepHours.greenMin,
    READINESS_CONFIG.sleepHours.amberMin
  );
  const sleepStatus = worstRag(sleepScoreStatus, sleepHoursStatus);

  const nutVals = rollingDailyScores(data.dailyEntries, 'nutritionScore', window, now);
  const nutAvg = nutVals.length > 0 ? nutVals.reduce((s, v) => s + v, 0) / nutVals.length : null;
  const nutStatus = scoreRag(
    nutAvg,
    READINESS_CONFIG.nutrition.greenMin,
    READINESS_CONFIG.nutrition.amberMin
  );

  let maxPain7d = 0;
  const painDates = new Set<string>();
  for (const inj of recentInjuries) {
    painDates.add(inj.date);
    if (inj.pain > maxPain7d) maxPain7d = inj.pain;
  }
  const daysWithPain7d = painDates.size;
  const consecHighPain = consecutiveHighPainDays(data.injuries, READINESS_CONFIG.pain.redMin, now);
  const painStatus: RagStatus =
    maxPain7d >= READINESS_CONFIG.pain.redMin
      ? 'red'
      : maxPain7d >= READINESS_CONFIG.pain.amberMin
        ? 'amber'
        : 'green';

  const todayStr = todayISO(now);
  const hasTodayRest = data.dailyEntries.some((d) => d.date === todayStr && d.restDay);
  const acwr = computeAUACWR(data.sessions, now, { includeTodayIfNoSessions: hasTodayRest });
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
  if (acwr.zone === 'danger') {
    reasons.push(`ACWR ${acwr.ratio!.toFixed(2)} (≥ ${READINESS_CONFIG.acwr.redMin})`);
  } else if (acwr.zone === 'high') {
    reasons.push(`ACWR ${acwr.ratio!.toFixed(2)} (> ${READINESS_CONFIG.acwr.sweetMax})`);
  }
  if (maxPain7d >= READINESS_CONFIG.pain.redMin) {
    reasons.push(`Sterk smerte (${maxPain7d}/10)`);
  } else if (maxPain7d >= READINESS_CONFIG.pain.level2Min || daysWithPain7d >= 2) {
    reasons.push(
      `Smerte registrert (${daysWithPain7d} ${daysWithPain7d === 1 ? 'dag' : 'dager'}, maks ${maxPain7d}/10)`
    );
  }
  if (sleepScoreStatus === 'red') reasons.push(`Lav søvnkvalitet (${sleepAvg!.toFixed(1)}/10)`);
  if (sleepHoursStatus === 'red') {
    reasons.push(`Lite søvn (${sleepHoursAvg!.toFixed(1)} t i snitt)`);
  }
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
      advice =
        'Sterk smerte registrert. Reduser belastningen, unngå ekstraøkter og vurder prat med trener eller fysio.';
    } else if (hasRedAcwr) {
      advice =
        'Belastningen har økt raskt mot 4-ukerssnittet. Kutt ekstra egentrening og prioriter søvn og næring.';
    } else {
      advice =
        'Restitusjonen er lav samtidig som belastningen er høy. Legg inn roligere økt og fokuser på søvn og mat.';
    }
  } else if (hasAmberAcwr || hasLevel2Pain || hasRedRecovery) {
    level = 2;
    call = 'modify';
    headline = 'Tilpass belastning';
    if (hasAmberAcwr) {
      advice =
        'ACWR over 1,3 – hold igjen på styrbare ekstraøkter (f.eks. egentrening) og følg med på restitusjon.';
    } else if (hasLevel2Pain) {
      advice =
        'Smerte er loggført – juster volum eller intensitet ved behov og følg med på utviklingen.';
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
    advice =
      'Lavere belastning enn vanlig (f.eks. rolig uke eller ferie) og god beredskap – fint rom for ekstra kvalitet.';
  }

  const sleepValueLabel =
    sleepAvg !== null
      ? sleepAvg.toFixed(1)
      : sleepHoursAvg !== null
        ? `${sleepHoursAvg.toFixed(1)} t`
        : '–';
  const sleepDetail =
    sleepAvg !== null
      ? sleepHoursAvg !== null
        ? `${sleepHoursAvg.toFixed(1)} t · ${sleepVals.length} dgr`
        : `${sleepVals.length} dgr siste 7 d`
      : sleepHoursAvg !== null
        ? `${sleepHoursVals.length} dgr siste 7 d`
        : 'Ikke ført';

  return {
    level,
    call,
    headline,
    advice,
    reasons,
    sleep: {
      avg7d: sleepAvg,
      avgHours7d: sleepHoursAvg,
      count: sleepVals.length,
      hoursCount: sleepHoursVals.length,
      status: sleepStatus,
      valueLabel: sleepValueLabel,
      detail: sleepDetail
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
      detail: acwr.insufficientHistory ? 'Bygger 4-ukers grunnlag' : ACWR_AU_ZONE_LABELS[acwr.zone]
    }
  };
}

export interface RpeSessionPoint {
  id: string;
  date: string;
  activity: ActivityType;
  rpe: number;
  durationMin: number;
  loadAU: number;
  note?: string;
}

function resolveWindowCutoff(
  days: number | 'all',
  items: { date: string }[],
  now: Date
): { cutoff: Date; spanDays: number } {
  const today = startOfDay(now);
  if (days === 'all') {
    let earliest: string | null = null;
    for (const it of items) {
      if (earliest === null || it.date < earliest) earliest = it.date;
    }
    if (earliest === null) return { cutoff: addDays(today, -6), spanDays: 7 };
    const start = parseDay(earliest);
    const span = Math.max(7, differenceInCalendarDays(today, start) + 1);
    return { cutoff: addDays(today, -(span - 1)), spanDays: span };
  }
  return { cutoff: addDays(today, -(days - 1)), spanDays: days };
}

/**
 * RPE-trend per individuell økt over tid («skjult tretthet»-sjekk).
 * Filtrerbar på aktivitetstype (eller 'all').
 */
export function rpeByActivitySeries(
  sessions: SessionEntry[],
  activityKey: ActivityType | 'all',
  days: number | 'all' = 60,
  now: Date = new Date()
): RpeSessionPoint[] {
  const { cutoff } = resolveWindowCutoff(days, sessions, now);
  const today = startOfDay(now);
  return sessions
    .filter((s) => {
      const d = parseDay(s.date);
      if (d < cutoff || d > today) return false;
      if (activityKey !== 'all' && s.activity !== activityKey) return false;
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt))
    .map((s) => ({
      id: s.id,
      date: s.date,
      activity: s.activity,
      rpe: s.rpe,
      durationMin: s.durationMin ?? 0,
      loadAU: sessionLoadAU(s),
      note: s.note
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

/** Oppsummering per økttype over siste `days` dager (fra individuelle økter). */
export function activityRpeSummaries(
  sessions: SessionEntry[],
  days: number | 'all' = 90,
  now: Date = new Date()
): ActivityRpeSummary[] {
  const { cutoff } = resolveWindowCutoff(days, sessions, now);
  const today = startOfDay(now);
  const map = new Map<
    ActivityType,
    { count: number; rpeSum: number; maxRpe: number; durSum: number; durCount: number; auSum: number }
  >();

  for (const s of sessions) {
    const d = parseDay(s.date);
    if (d < cutoff || d > today) continue;
    const cur = map.get(s.activity) ?? {
      count: 0,
      rpeSum: 0,
      maxRpe: 0,
      durSum: 0,
      durCount: 0,
      auSum: 0
    };
    cur.count += 1;
    cur.rpeSum += s.rpe;
    cur.maxRpe = Math.max(cur.maxRpe, s.rpe);
    if (s.durationMin != null && s.durationMin > 0) {
      cur.durSum += s.durationMin;
      cur.durCount += 1;
    }
    cur.auSum += sessionLoadAU(s);
    map.set(s.activity, cur);
  }

  return Array.from(map.entries())
    .map(([key, v]) => ({
      key,
      count: v.count,
      avgRpe: v.count > 0 ? v.rpeSum / v.count : 0,
      maxRpe: v.maxRpe,
      avgDurationMin: v.durCount > 0 ? v.durSum / v.durCount : 0,
      totalLoadAU: Math.round(v.auSum)
    }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Antall timer trent siste 7 dager (sum av øktenes varighet).
 * Ekskluderer i dag med mindre i dag allerede har registrert data.
 */
export function hoursTrainedLast7Days(
  data: V2Data,
  now: Date = new Date()
): { hours: number; minutes: number; includesToday: boolean } {
  const today = startOfDay(now);
  const todayStr = todayISO(today);
  const includesToday = hasAnyDayData(todayStr, data);
  const endDay = includesToday ? today : addDays(today, -1);

  const windowDates = new Set<string>();
  for (let i = 0; i < 7; i++) {
    windowDates.add(toISODate(addDays(endDay, -i)));
  }

  let minutes = 0;
  for (const s of data.sessions) {
    if (windowDates.has(s.date) && s.durationMin && s.durationMin > 0) {
      minutes += s.durationMin;
    }
  }
  return { hours: minutes / 60, minutes, includesToday };
}

export interface MonotonyStrainResult {
  weeklyLoadAU: number;
  dailyMeanAU: number;
  dailyStdAU: number;
  monotony: number | null;
  strain: number | null;
  level: 'low' | 'moderate' | 'high' | 'unknown';
  includesToday: boolean;
}

/**
 * Fosters treningsmonotoni (snitt / standardavvik av dagsbelastning over 7 dager)
 * og treningsstress/strain (ukebelastning × monotoni).
 */
export function computeMonotonyAndStrain(
  sessions: SessionEntry[],
  now: Date = new Date(),
  includeTodayIfEmpty = false
): MonotonyStrainResult {
  const byDate = new Map<string, number>();
  for (const s of sessions) {
    byDate.set(s.date, (byDate.get(s.date) ?? 0) + sessionLoadAU(s));
  }
  const today = startOfDay(now);
  const includesToday = byDate.has(toISODate(today)) || includeTodayIfEmpty;
  const endDay = includesToday ? today : addDays(today, -1);

  const dailyLoads: number[] = [];
  for (let off = 0; off < 7; off++) {
    dailyLoads.push(byDate.get(toISODate(addDays(endDay, -off))) ?? 0);
  }
  const weeklyLoadAU = Math.round(dailyLoads.reduce((a, b) => a + b, 0));
  const mean = weeklyLoadAU / 7;
  const variance = dailyLoads.reduce((sum, x) => sum + (x - mean) ** 2, 0) / 7;
  const std = Math.sqrt(variance);

  if (weeklyLoadAU <= 0 || std <= 0) {
    return {
      weeklyLoadAU,
      dailyMeanAU: Math.round(mean),
      dailyStdAU: Math.round(std),
      monotony: null,
      strain: null,
      level: 'unknown',
      includesToday
    };
  }

  const monotony = mean / std;
  const strain = weeklyLoadAU * monotony;
  const level: MonotonyStrainResult['level'] =
    monotony >= READINESS_CONFIG.monotony.highMin
      ? 'high'
      : monotony >= READINESS_CONFIG.monotony.moderateMin
        ? 'moderate'
        : 'low';

  return {
    weeklyLoadAU,
    dailyMeanAU: Math.round(mean),
    dailyStdAU: Math.round(std),
    monotony,
    strain: Math.round(strain),
    level,
    includesToday
  };
}

/**
 * Vektet dags-RPE (total AU / total varighet i minutter, avrundet til 1 desimal).
 * Faller tilbake til uvektet snitt dersom ingen økter har varighet > 0.
 */
export function weightedDayRpe(daySessions: SessionEntry[]): number | null {
  if (daySessions.length === 0) return null;
  let au = 0;
  let dur = 0;
  for (const s of daySessions) {
    if (s.durationMin != null && s.durationMin > 0) {
      au += s.rpe * s.durationMin;
      dur += s.durationMin;
    }
  }
  if (dur > 0) {
    return Math.round((au / dur) * 10) / 10;
  }
  const avg = daySessions.reduce((sum, s) => sum + s.rpe, 0) / daySessions.length;
  return Math.round(avg * 10) / 10;
}

/** Formaterer minutter til lesbar tekst (f.eks. 90 -> "1 t 30 min", 120 -> "2 t"). */
export function formatDurationHM(minutes?: number | null): string {
  if (minutes == null || minutes < 0) return '';
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} t`;
  return `${h} t ${m} min`;
}

export interface DailyStats30Point {
  date: string;
  loadAU: number;
  weightedRpe: number | null;
  sessionCount: number;
  durationMin: number;
  sleepScore: number | null;
  sleepHours: number | null;
  nutritionScore: number | null;
}

/** Daglig serie for siste `days` dager (eller `'all'`): dagsbelastning = sum av dagens økter (sRPE AU) og vektet RPE. */
export function dailyStats30Series(
  data: V2Data,
  days: number | 'all' = 30,
  now: Date = new Date()
): DailyStats30Point[] {
  const { sessionsByDate, dailyByDate } = groupV2ByDate(data);
  const allItems = [...data.sessions, ...data.dailyEntries, ...data.injuries];
  const { spanDays } = resolveWindowCutoff(days, allItems, now);
  const today = startOfDay(now);
  const out: DailyStats30Point[] = [];
  for (let i = spanDays - 1; i >= 0; i--) {
    const iso = toISODate(addDays(today, -i));
    const daySessions = sessionsByDate.get(iso) ?? [];
    const daily = dailyByDate.get(iso);
    out.push({
      date: iso,
      loadAU: daySessions.reduce((sum, s) => sum + sessionLoadAU(s), 0),
      weightedRpe: weightedDayRpe(daySessions),
      sessionCount: daySessions.length,
      durationMin: daySessions.reduce((sum, s) => sum + (s.durationMin ?? 0), 0),
      sleepScore: daily?.sleepScore ?? null,
      sleepHours: daily?.sleepHours ?? null,
      nutritionScore: daily?.nutritionScore ?? null
    });
  }
  return out;
}

/** Aggregering av skader per kroppsdel over siste `days` dager (eller `'all'`). */
export function painByBodyPart(
  injuries: InjuryEntry[],
  days: number | 'all' = 30,
  now: Date = new Date()
): Record<BodyPart, { count: number; totalLevel: number; maxLevel: number }> {
  const { cutoff } = resolveWindowCutoff(days, injuries, now);
  const today = startOfDay(now);
  const agg: Record<BodyPart, { count: number; totalLevel: number; maxLevel: number }> = {};
  for (const inj of injuries) {
    const d = parseDay(inj.date);
    if (d < cutoff || d > today) continue;
    const cur = agg[inj.bodyPart] ?? { count: 0, totalLevel: 0, maxLevel: 0 };
    cur.count += 1;
    cur.totalLevel += inj.pain;
    cur.maxLevel = Math.max(cur.maxLevel, inj.pain);
    agg[inj.bodyPart] = cur;
  }
  return agg;
}

export interface InjuryTrendSummary {
  bodyPart: BodyPart;
  count: number;
  latestDate: string;
  latestPain: number;
  maxPain: number;
  avgPain: number;
  trend: 'up' | 'down' | 'stable';
  points: { date: string; pain: number }[];
}

/** Longitudinell smertetrend per kroppsdel for valgt tidsrom. */
export function injuryTrendsByBodyPart(
  injuries: InjuryEntry[],
  days: number | 'all' = 30,
  now: Date = new Date()
): InjuryTrendSummary[] {
  const { cutoff } = resolveWindowCutoff(days, injuries, now);
  const today = startOfDay(now);
  const map = new Map<BodyPart, Map<string, number>>();

  for (const inj of injuries) {
    const d = parseDay(inj.date);
    if (d < cutoff || d > today) continue;
    const byDate = map.get(inj.bodyPart) ?? new Map<string, number>();
    byDate.set(inj.date, Math.max(byDate.get(inj.date) ?? 0, inj.pain));
    map.set(inj.bodyPart, byDate);
  }

  return Array.from(map.entries())
    .map(([bodyPart, byDate]) => {
      const points = Array.from(byDate.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, pain]) => ({ date, pain }));
      const latest = points[points.length - 1];
      const prev = points.length >= 2 ? points[points.length - 2] : null;
      const trend: InjuryTrendSummary['trend'] =
        prev === null
          ? 'stable'
          : latest.pain > prev.pain
            ? 'up'
            : latest.pain < prev.pain
              ? 'down'
              : 'stable';
      const maxPain = Math.max(...points.map((p) => p.pain));
      const avgPain = points.reduce((s, p) => s + p.pain, 0) / points.length;
      return {
        bodyPart,
        count: points.length,
        latestDate: latest.date,
        latestPain: latest.pain,
        maxPain,
        avgPain,
        trend,
        points
      };
    })
    .sort((a, b) => b.latestDate.localeCompare(a.latestDate) || b.latestPain - a.latestPain);
}

export function avgScore(values: (number | undefined | null)[]): number | null {
  const nums = values.filter((v): v is number => v != null);
  return nums.length > 0 ? nums.reduce((s, v) => s + v, 0) / nums.length : null;
}

export interface LogTableRow {
  date: string; // yyyy-MM-dd
  weekday: string; // man, tir, ons …
  durationHours: number | null;
  loadAU: number | null; // sum sRPE AU for dagen
  weightedRpe: number | null; // vektet dags-RPE (AU / varighet)
  avgRpe: number | null; // snitt RPE over øktene den dagen
  sessionCount: number;
  restDay: boolean;
  pain: number; // sum smertenivåer
  hasPain: boolean;
  sleepScore: number | null;
  sleepHours: number | null;
  nutritionScore: number | null;
  status: DayStatus;
  logged: boolean;
}

/**
 * Rader for loggtabellen for et valgfritt datointervall (inkluderende), nyeste først.
 * Brukes både i Statistikk (siste 90 dager) og i «Forenklet eksport» (.xlsx).
 */
export function logTableRowsForRange(
  data: V2Data,
  range: { from?: string; to?: string },
  now: Date = new Date()
): LogTableRow[] {
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const today = startOfDay(now);
  const todayStr = toISODate(today);

  const endDate = range.to ? parseDay(range.to) : today;
  let startDate: Date;
  if (range.from) {
    startDate = parseDay(range.from);
  } else {
    const allDates = [
      ...sessionsByDate.keys(),
      ...injuriesByDate.keys(),
      ...dailyByDate.keys()
    ].sort();
    if (allDates.length === 0) return [];
    startDate = parseDay(allDates[0]);
  }

  if (startDate > endDate) return [];

  const rows: LogTableRow[] = [];
  for (let cursor = endDate; cursor >= startDate; cursor = addDays(cursor, -1)) {
    const iso = toISODate(cursor);
    const daySessions = sessionsByDate.get(iso) ?? [];
    const dayInjuries = injuriesByDate.get(iso) ?? [];
    const daily = dailyByDate.get(iso);
    const totalMin = daySessions.reduce((s, x) => s + (x.durationMin ?? 0), 0);
    const totalAU = daySessions.reduce((s, x) => s + sessionLoadAU(x), 0);
    const avgRpe =
      daySessions.length > 0
        ? Math.round((daySessions.reduce((s, x) => s + x.rpe, 0) / daySessions.length) * 10) / 10
        : null;
    const pain = dayInjuries.reduce((s, p) => s + p.pain, 0);
    const status = getDayStatus(iso, daySessions, dayInjuries, daily, todayStr);
    const restDay = isEffectiveRestDay(daySessions, daily);
    const logged = status === 'complete' || status === 'incomplete';

    rows.push({
      date: iso,
      weekday: WEEKDAY_LABELS_SHORT[weekdayIndex(iso)],
      durationHours: totalMin > 0 ? totalMin / 60 : null,
      loadAU: daySessions.length > 0 && totalAU > 0 ? totalAU : null,
      weightedRpe: weightedDayRpe(daySessions),
      avgRpe,
      sessionCount: daySessions.length,
      restDay,
      pain,
      hasPain: dayInjuries.length > 0,
      sleepScore: daily?.sleepScore ?? null,
      sleepHours: daily?.sleepHours ?? null,
      nutritionScore: daily?.nutritionScore ?? null,
      status,
      logged
    });
  }
  return rows;
}

/**
 * Rader for loggtabellen: alle datoer de siste `days` dagene (inkl. i dag),
 * nyeste først. Dagsbelastning = sum av dagens økter (sRPE AU) og vektet RPE.
 */
export function logTableRows(
  data: V2Data,
  days = 90,
  now: Date = new Date()
): LogTableRow[] {
  const today = startOfDay(now);
  return logTableRowsForRange(
    data,
    {
      from: toISODate(addDays(today, -(days - 1))),
      to: toISODate(today)
    },
    now
  );
}

export { differenceInCalendarDays };
