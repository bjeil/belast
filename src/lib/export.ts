import { addDays, startOfDay } from 'date-fns';
import type { Category, DailyEntry, DayEntry, InjuryEntry, SessionEntry, V2Data } from './types';
import { categoryLabel } from './categories';
import { formatDayLong, formatDayShort, parseDay, toISODate, todayISO } from './dates';
import { convertLegacyDayEntry } from './migrationSplit';
import { groupV2ByDate, isEffectiveRestDay } from './completeness';
import {
  ACWR_AU_ZONE_LABELS,
  avgScore,
  computeAUACWR,
  formatDurationHM,
  sessionLoadAU,
  weightedDayRpe,
  type AcwrZone
} from './stats';

export interface BackupFileV4 {
  format: 'belast-backup';
  version: 4;
  exportedAt: string;
  categories?: Category[];
  sessions: SessionEntry[];
  injuries: InjuryEntry[];
  dailyEntries: DailyEntry[];
}

export interface ParsedBackup {
  version: 1 | 2 | 3 | 4;
  categories?: Category[];
  sessions: SessionEntry[];
  injuries: InjuryEntry[];
  dailyEntries: DailyEntry[];
}

export function buildBackup(data: V2Data, categories: Category[] = []): BackupFileV4 {
  return {
    format: 'belast-backup',
    version: 4,
    exportedAt: new Date().toISOString(),
    categories,
    sessions: data.sessions,
    injuries: data.injuries,
    dailyEntries: data.dailyEntries
  };
}

export function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  triggerDownload(blob, filename);
}

export function exportBackup(data: V2Data, categories: Category[] = []): void {
  const date = new Date().toISOString().slice(0, 10);
  downloadJson(buildBackup(data, categories), `belast-backup-${date}.json`);
}

/** Parser JSON-backup (v4 direkte, eller konverterer eldre v1–v3 backups via split-reglene). */
export function parseBackup(text: string): ParsedBackup {
  const parsed = JSON.parse(text);
  if (parsed?.format !== 'belast-backup') {
    throw new Error('Ugyldig backup-fil');
  }

  if (parsed.version === 4) {
    if (
      !Array.isArray(parsed.sessions) ||
      !Array.isArray(parsed.injuries) ||
      !Array.isArray(parsed.dailyEntries)
    ) {
      throw new Error('Backup-filen (v4) mangler sessions, injuries eller dailyEntries');
    }
    return {
      version: 4,
      categories: Array.isArray(parsed.categories) ? parsed.categories : undefined,
      sessions: parsed.sessions,
      injuries: parsed.injuries,
      dailyEntries: parsed.dailyEntries
    };
  }

  if (parsed.version === 1 || parsed.version === 2 || parsed.version === 3) {
    if (!Array.isArray(parsed.entries)) {
      throw new Error('Backup-filen mangler registreringer');
    }
    const sessions: SessionEntry[] = [];
    const injuries: InjuryEntry[] = [];
    const dailyEntries: DailyEntry[] = [];
    for (const entry of parsed.entries as DayEntry[]) {
      const converted = convertLegacyDayEntry(entry);
      sessions.push(...converted.sessions);
      injuries.push(...converted.injuries);
      dailyEntries.push(converted.dailyEntry);
    }
    return {
      version: parsed.version,
      categories: Array.isArray(parsed.categories) ? parsed.categories : undefined,
      sessions,
      injuries,
      dailyEntries
    };
  }

  throw new Error('Ugyldig backup-versjon');
}

function activityLabel(categories: Category[], key: string): string {
  return categoryLabel(categories, 'activity', key).label;
}

function bodyPartLabel(categories: Category[], key: string): string {
  return categoryLabel(categories, 'body_part', key).label;
}

export function buildCsv(data: V2Data, categories: Category[] = []): string {
  const header = [
    'Dato',
    'Ukedag',
    'Type',
    'Aktivitet / Kroppsdel',
    'RPE / Smerte (1-10)',
    'Varighet (min)',
    'sRPE (AU)',
    'Søvn (1-10)',
    'Søvn (timer)',
    'Næring (1-10)',
    'Hviledag',
    'Kommentar'
  ];
  const escape = (v: string): string => `"${v.replace(/"/g, '""')}"`;
  const rows: string[] = [header.map(escape).join(';')];

  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const allDates = new Set<string>([
    ...sessionsByDate.keys(),
    ...injuriesByDate.keys(),
    ...dailyByDate.keys()
  ]);

  const sortedDates = Array.from(allDates).sort();
  for (const date of sortedDates) {
    const weekday = formatDayLong(date).split(' ')[0];
    const daily = dailyByDate.get(date);
    const daySessions = sessionsByDate.get(date) ?? [];
    const dayInjuries = injuriesByDate.get(date) ?? [];
    const restDay = isEffectiveRestDay(daySessions, daily) ? 'Ja' : '';
    const sleepScore = daily?.sleepScore != null ? String(daily.sleepScore) : '';
    const sleepHours = daily?.sleepHours != null ? String(daily.sleepHours) : '';
    const nutrition = daily?.nutritionScore != null ? String(daily.nutritionScore) : '';

    if (daySessions.length === 0 && dayInjuries.length === 0) {
      rows.push(
        [date, weekday, 'Dag', '', '', '', '', sleepScore, sleepHours, nutrition, restDay, daily?.note ?? '']
          .map((v) => escape(String(v)))
          .join(';')
      );
      continue;
    }

    for (const s of daySessions) {
      const au = s.durationMin && s.durationMin > 0 ? String(s.rpe * s.durationMin) : '';
      rows.push(
        [
          date,
          weekday,
          'Økt',
          activityLabel(categories, s.activity),
          String(s.rpe),
          s.durationMin != null ? String(s.durationMin) : '',
          au,
          sleepScore,
          sleepHours,
          nutrition,
          '',
          s.note ?? daily?.note ?? ''
        ]
          .map((v) => escape(String(v)))
          .join(';')
      );
    }

    for (const inj of dayInjuries) {
      rows.push(
        [
          date,
          weekday,
          'Skade',
          bodyPartLabel(categories, inj.bodyPart),
          String(inj.pain),
          '',
          '',
          sleepScore,
          sleepHours,
          nutrition,
          restDay,
          inj.note ?? ''
        ]
          .map((v) => escape(String(v)))
          .join(';')
      );
    }
  }

  return '﻿' + rows.join('\n');
}

export function exportCsv(data: V2Data, categories: Category[] = []): void {
  const date = new Date().toISOString().slice(0, 10);
  const blob = new Blob([buildCsv(data, categories)], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, `belast-${date}.csv`);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Deling med trener / fysioterapeut (tidsrom, sammendrag, sanert JSON, Share API)
// ---------------------------------------------------------------------------

export type ExportRangePreset = '7d' | '30d' | '90d' | 'all' | 'custom';
export type ShareFormat = 'csv' | 'json' | 'text';

export interface DateRange {
  from?: string;
  to?: string;
}

export interface ShareOptions {
  range?: DateRange;
  preset?: ExportRangePreset;
  now?: Date;
  fullDataForAcwr?: V2Data;
}

export interface ShareMetrics {
  from: string | null;
  to: string | null;
  loggedDays: number;
  sessionCount: number;
  totalDurationMin: number;
  totalLoadAU: number;
  weightedAvgRpe: number | null;
  restDays: number;
  avgSleepScore: number | null;
  avgSleepHours: number | null;
  avgNutritionScore: number | null;
  injuryCount: number;
  injuryDays: number;
  maxPain: number;
  topBodyParts: { key: string; label: string; count: number; maxPain: number }[];
  acwr: { ratio: number | null; zone: AcwrZone; label: string };
}

export interface ShareJsonV1 {
  format: 'belast-share';
  version: 1;
  exportedAt: string;
  range: { from: string | null; to: string | null };
  summary: string;
  metrics: ShareMetrics;
  categories: Pick<Category, 'kind' | 'key' | 'label' | 'active'>[];
  sessions: {
    date: string;
    activity: string;
    activityLabel: string;
    rpe: number;
    durationMin?: number;
    loadAU: number;
    note?: string;
  }[];
  injuries: {
    date: string;
    bodyPart: string;
    bodyPartLabel: string;
    pain: number;
    note?: string;
  }[];
  dailyEntries: {
    date: string;
    sleepScore?: number;
    sleepHours?: number;
    nutritionScore?: number;
    restDay: boolean;
    note?: string;
  }[];
}

export interface ShareOutcome {
  outcome: 'shared' | 'downloaded' | 'copied' | 'cancelled' | 'unsupported';
  includedSummary?: boolean;
  fallback?: boolean;
}

/** Returnerer false hvis både from og to er satt og from > to. */
export function isValidDateRange(range: DateRange): boolean {
  if (range.from && range.to && range.from > range.to) {
    return false;
  }
  return true;
}

/** Løser et forhåndsvalg (7d/30d/90d/all/custom) til inkluderende ISO-datointervall. */
export function resolveDateRange(
  preset: ExportRangePreset,
  custom: DateRange = {},
  now: Date = new Date()
): DateRange {
  if (preset === 'all') return {};
  if (preset === 'custom') {
    return {
      from: custom.from || undefined,
      to: custom.to || undefined
    };
  }
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const today = startOfDay(now);
  return {
    from: toISODate(addDays(today, -(days - 1))),
    to: toISODate(today)
  };
}

/** Filtrerer v2-data på inkluderende ISO-datointervall. */
export function filterV2DataByRange(data: V2Data, range: DateRange): V2Data {
  if (!isValidDateRange(range)) {
    return { sessions: [], injuries: [], dailyEntries: [] };
  }
  const { from, to } = range;
  const inRange = (item: { date: string }) =>
    (!from || item.date >= from) && (!to || item.date <= to);
  return {
    sessions: data.sessions.filter(inRange),
    injuries: data.injuries.filter(inRange),
    dailyEntries: data.dailyEntries.filter(inRange)
  };
}

export function hasAnyExportData(data: V2Data): boolean {
  return data.sessions.length > 0 || data.injuries.length > 0 || data.dailyEntries.length > 0;
}

/** Formaterer heltall med vanlig mellomrom som tusenskilletegn (deterministisk på tvers av ICU). */
function formatInt(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function formatDec(n: number, digits = 1): string {
  return n.toFixed(digits).replace('.', ',');
}

function formatShortNoDot(iso: string): string {
  return formatDayShort(iso).replace(/\.$/, '');
}

function formatPeriodLabel(range: DateRange | undefined, preset: ExportRangePreset | undefined): string {
  if (preset === 'all') return 'alle data';
  const from = range?.from;
  const to = range?.to;
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
    if (from && to) {
      return `siste ${days} dager: ${formatShortNoDot(from)} – ${formatShortNoDot(to)}`;
    }
    return `siste ${days} dager`;
  }
  if (from && to) return `${formatShortNoDot(from)} – ${formatShortNoDot(to)}`;
  if (from) return `fra ${formatShortNoDot(from)}`;
  if (to) return `til ${formatShortNoDot(to)}`;
  return 'alle data';
}

export function computeShareMetrics(
  data: V2Data,
  categories: Category[] = [],
  options?: ShareOptions
): ShareMetrics {
  const { sessionsByDate, injuriesByDate, dailyByDate } = groupV2ByDate(data);
  const allDates = new Set<string>([
    ...sessionsByDate.keys(),
    ...injuriesByDate.keys(),
    ...dailyByDate.keys()
  ]);

  let restDays = 0;
  for (const d of allDates) {
    if (isEffectiveRestDay(sessionsByDate.get(d) ?? [], dailyByDate.get(d))) {
      restDays += 1;
    }
  }

  const totalDurationMin = data.sessions.reduce((sum, s) => sum + (s.durationMin ?? 0), 0);
  const totalLoadAU = Math.round(data.sessions.reduce((sum, s) => sum + sessionLoadAU(s), 0));
  const weightedAvgRpe = weightedDayRpe(data.sessions);

  const avgSleepScore = avgScore(data.dailyEntries.map((d) => d.sleepScore));
  const avgSleepHours = avgScore(data.dailyEntries.map((d) => d.sleepHours));
  const avgNutritionScore = avgScore(data.dailyEntries.map((d) => d.nutritionScore));

  let maxPain = 0;
  const partMap = new Map<string, { count: number; maxPain: number }>();
  for (const inj of data.injuries) {
    if (inj.pain > maxPain) maxPain = inj.pain;
    const cur = partMap.get(inj.bodyPart) ?? { count: 0, maxPain: 0 };
    cur.count += 1;
    cur.maxPain = Math.max(cur.maxPain, inj.pain);
    partMap.set(inj.bodyPart, cur);
  }
  const topBodyParts = Array.from(partMap.entries())
    .map(([key, v]) => ({
      key,
      label: bodyPartLabel(categories, key),
      count: v.count,
      maxPain: v.maxPain
    }))
    .sort((a, b) => b.count - a.count || b.maxPain - a.maxPain);

  const acwrSource = options?.fullDataForAcwr ?? data;
  const acwrNow = options?.range?.to ? parseDay(options.range.to) : (options?.now ?? new Date());
  const acwrResult = computeAUACWR(acwrSource.sessions, acwrNow);

  return {
    from: options?.range?.from ?? null,
    to: options?.range?.to ?? null,
    loggedDays: allDates.size,
    sessionCount: data.sessions.length,
    totalDurationMin,
    totalLoadAU,
    weightedAvgRpe,
    restDays,
    avgSleepScore,
    avgSleepHours,
    avgNutritionScore,
    injuryCount: data.injuries.length,
    injuryDays: injuriesByDate.size,
    maxPain,
    topBodyParts,
    acwr: {
      ratio: acwrResult.ratio,
      zone: acwrResult.zone,
      label: ACWR_AU_ZONE_LABELS[acwrResult.zone]
    }
  };
}

/** Genererer lesbar sammendragstekst med nøkkeltall. Inkluderer aldri navn, e-post eller kontodata. */
export function buildShareSummary(
  data: V2Data,
  categories: Category[] = [],
  options?: ShareOptions
): string {
  const period = formatPeriodLabel(options?.range, options?.preset);
  const lines: string[] = [`Belast – treningsoversikt (${period})`];

  if (!hasAnyExportData(data)) {
    lines.push('Ingen registreringer i valgt tidsrom.');
    return lines.join('\n');
  }

  const m = computeShareMetrics(data, categories, options);

  const durationText = m.totalDurationMin > 0 ? ` (${formatDurationHM(m.totalDurationMin)})` : '';
  lines.push(`Økter: ${m.sessionCount}${durationText} · Hviledager: ${m.restDays}`);

  if (m.sessionCount > 0) {
    const loadParts: string[] = [`Belastning: ${formatInt(m.totalLoadAU)} AU`];
    if (m.weightedAvgRpe !== null) {
      loadParts.push(`Snitt RPE: ${formatDec(m.weightedAvgRpe)}/10`);
    }
    lines.push(loadParts.join(' · '));
  }

  if (m.acwr.ratio !== null) {
    lines.push(`ACWR: ${formatDec(m.acwr.ratio, 2)} (${m.acwr.label})`);
  }

  if (m.avgSleepScore !== null || m.avgSleepHours !== null) {
    const sleepParts: string[] = [];
    if (m.avgSleepScore !== null) sleepParts.push(`${formatDec(m.avgSleepScore)}/10`);
    if (m.avgSleepHours !== null) sleepParts.push(`${formatDec(m.avgSleepHours)} t i snitt`);
    lines.push(`Søvn: ${sleepParts.join(' · ')}`);
  }

  if (m.avgNutritionScore !== null) {
    lines.push(`Næring: ${formatDec(m.avgNutritionScore)}/10`);
  }

  if (m.injuryCount === 0) {
    lines.push('Smerte/skade: Ingen registrert');
  } else {
    const partsText = m.topBodyParts
      .slice(0, 3)
      .map((p) => `${p.label} (${p.count})`)
      .join(', ');
    lines.push(
      `Smerte/skade: ${m.injuryCount} registreringer (maks ${m.maxPain}/10) – ${partsText}`
    );
  }

  return lines.join('\n');
}

/** Bygger sanert JSON-eksport beregnet på deling (uten bruker-id, intern id eller synk-metadata). */
export function buildShareJson(
  data: V2Data,
  categories: Category[] = [],
  options?: ShareOptions
): ShareJsonV1 {
  const metrics = computeShareMetrics(data, categories, options);
  const summary = buildShareSummary(data, categories, options);

  return {
    format: 'belast-share',
    version: 1,
    exportedAt: (options?.now ?? new Date()).toISOString(),
    range: {
      from: metrics.from,
      to: metrics.to
    },
    summary,
    metrics,
    categories: categories.map(({ kind, key, label, active }) => ({
      kind,
      key,
      label,
      active
    })),
    sessions: [...data.sessions]
      .sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt))
      .map((s) => ({
        date: s.date,
        activity: s.activity,
        activityLabel: activityLabel(categories, s.activity),
        rpe: s.rpe,
        ...(s.durationMin != null ? { durationMin: s.durationMin } : {}),
        loadAU: sessionLoadAU(s),
        ...(s.note ? { note: s.note } : {})
      })),
    injuries: [...data.injuries]
      .sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt))
      .map((inj) => ({
        date: inj.date,
        bodyPart: inj.bodyPart,
        bodyPartLabel: bodyPartLabel(categories, inj.bodyPart),
        pain: inj.pain,
        ...(inj.note ? { note: inj.note } : {})
      })),
    dailyEntries: [...data.dailyEntries]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({
        date: d.date,
        ...(d.sleepScore != null ? { sleepScore: d.sleepScore } : {}),
        ...(d.sleepHours != null ? { sleepHours: d.sleepHours } : {}),
        ...(d.nutritionScore != null ? { nutritionScore: d.nutritionScore } : {}),
        restDay: d.restDay,
        ...(d.note ? { note: d.note } : {})
      }))
  };
}

export function buildShareFilename(
  format: 'csv' | 'json',
  preset: ExportRangePreset,
  range: DateRange,
  now: Date = new Date()
): string {
  const today = todayISO(now);
  const ext = format;
  if (preset === 'all') return `belast-${today}.${ext}`;
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    return `belast-siste-${preset}-${today}.${ext}`;
  }
  return `belast-${range.from ?? 'start'}-til-${range.to ?? today}.${ext}`;
}

export function canUseWebShareText(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export function canUseWebShareFiles(mimeType = 'text/csv'): boolean {
  if (!canUseWebShareText() || typeof navigator.canShare !== 'function' || typeof File === 'undefined') {
    return false;
  }
  try {
    const ext = mimeType.includes('json') ? 'json' : 'csv';
    return navigator.canShare({
      files: [new File([''], `belast.${ext}`, { type: mimeType })]
    });
  } catch {
    return false;
  }
}

export async function shareExport(params: {
  data: V2Data;
  fullData?: V2Data;
  categories?: Category[];
  format: ShareFormat;
  preset: ExportRangePreset;
  range: DateRange;
  forceDownload?: boolean;
  now?: Date;
}): Promise<ShareOutcome> {
  const {
    data,
    fullData,
    categories = [],
    format,
    preset,
    range,
    forceDownload = false,
    now
  } = params;

  const summary = buildShareSummary(data, categories, {
    range,
    preset,
    now,
    fullDataForAcwr: fullData
  });
  const title = 'Belast – treningsdata';

  if (format === 'text') {
    if (!forceDownload && canUseWebShareText()) {
      try {
        await navigator.share({ title, text: summary });
        return { outcome: 'shared', includedSummary: true };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { outcome: 'cancelled' };
        }
        // Fallback til utklippstavle
      }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(summary);
      return { outcome: 'copied', includedSummary: true };
    }
    return { outcome: 'unsupported' };
  }

  const content =
    format === 'csv'
      ? buildCsv(data, categories)
      : JSON.stringify(
          buildShareJson(data, categories, { range, preset, now, fullDataForAcwr: fullData }),
          null,
          2
        );
  const mimeType = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json';
  const filename = buildShareFilename(format, preset, range, now);
  const blob = new Blob([content], { type: mimeType });

  if (
    !forceDownload &&
    canUseWebShareText() &&
    typeof navigator.canShare === 'function' &&
    typeof File !== 'undefined'
  ) {
    const file = new File([blob], filename, { type: mimeType });
    let canWithText = false;
    let canFileOnly = false;
    try {
      canWithText = navigator.canShare({ files: [file], title, text: summary });
    } catch {
      canWithText = false;
    }
    if (!canWithText) {
      try {
        canFileOnly = navigator.canShare({ files: [file] });
      } catch {
        canFileOnly = false;
      }
    }

    if (canWithText || canFileOnly) {
      try {
        await navigator.share(
          canWithText ? { files: [file], title, text: summary } : { files: [file], title }
        );
        return { outcome: 'shared', includedSummary: canWithText };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { outcome: 'cancelled' };
        }
        triggerDownload(blob, filename);
        return { outcome: 'downloaded', fallback: true };
      }
    }
  }

  triggerDownload(blob, filename);
  return { outcome: 'downloaded', fallback: false };
}
