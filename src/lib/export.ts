import { addDays, startOfDay } from 'date-fns';
import type { Category, DailyEntry, DayEntry, InjuryEntry, SessionEntry, V2Data } from './types';
import { categoryLabel } from './categories';
import { formatDayLong, formatDayShort, parseDay, toISODate, todayISO } from './dates';
import { convertLegacyDayEntry, deterministicUuid } from './migrationSplit';
import { groupV2ByDate, isEffectiveRestDay } from './completeness';
import {
  ACWR_AU_ZONE_LABELS,
  avgScore,
  computeAUACWR,
  formatDurationHM,
  logTableRowsForRange,
  sessionLoadAU,
  weightedDayRpe,
  type AcwrZone
} from './stats';
import { buildXlsx, XLSX_MIME_TYPE, type XlsxCellValue } from './xlsx';

const utf8Encoder = new TextEncoder();

function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  const bytes = utf8Encoder.encode(text);
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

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
  const blob = new Blob([encodeUtf8(JSON.stringify(data, null, 2))], {
    type: 'application/json;charset=utf-8'
  });
  triggerDownload(blob, filename);
}

export function exportBackup(data: V2Data, categories: Category[] = []): void {
  const date = new Date().toISOString().slice(0, 10);
  downloadJson(buildBackup(data, categories), `belast-backup-${date}.json`);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(v: unknown): v is string {
  return typeof v === 'string' && ISO_DATE_RE.test(v);
}

function isFiniteInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function validateSessionRecord(raw: unknown, idx: number): SessionEntry {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Ugyldig økt på rad ${idx + 1}`);
  }
  const s = raw as Partial<SessionEntry>;
  if (typeof s.id !== 'string' || !s.id.trim()) {
    throw new Error(`Økt på rad ${idx + 1} mangler gyldig id`);
  }
  if (!isValidIsoDate(s.date)) {
    throw new Error(`Økt på rad ${idx + 1} har ugyldig dato`);
  }
  if (typeof s.activity !== 'string' || !s.activity.trim()) {
    throw new Error(`Økt på rad ${idx + 1} mangler aktivitetstype`);
  }
  if (!isFiniteInRange(s.rpe, 1, 10)) {
    throw new Error(`Økt på rad ${idx + 1} har ugyldig RPE (må være 1–10)`);
  }
  if (s.durationMin != null && !isFiniteInRange(s.durationMin, 0, 1440)) {
    throw new Error(`Økt på rad ${idx + 1} har ugyldig varighet (må være 0–1440 min)`);
  }
  return {
    id: s.id,
    date: s.date,
    activity: s.activity,
    rpe: Math.round(s.rpe),
    durationMin: s.durationMin != null ? Math.round(s.durationMin) : undefined,
    note: typeof s.note === 'string' ? s.note : undefined,
    updatedAt: typeof s.updatedAt === 'string' && s.updatedAt ? s.updatedAt : new Date().toISOString()
  };
}

function validateInjuryRecord(raw: unknown, idx: number): InjuryEntry {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Ugyldig skade på rad ${idx + 1}`);
  }
  const inj = raw as Partial<InjuryEntry>;
  if (typeof inj.id !== 'string' || !inj.id.trim()) {
    throw new Error(`Skade på rad ${idx + 1} mangler gyldig id`);
  }
  if (!isValidIsoDate(inj.date)) {
    throw new Error(`Skade på rad ${idx + 1} har ugyldig dato`);
  }
  if (typeof inj.bodyPart !== 'string' || !inj.bodyPart.trim()) {
    throw new Error(`Skade på rad ${idx + 1} mangler kroppsdel`);
  }
  if (!isFiniteInRange(inj.pain, 1, 10)) {
    throw new Error(`Skade på rad ${idx + 1} har ugyldig smertenivå (må være 1–10)`);
  }
  return {
    id: inj.id,
    date: inj.date,
    bodyPart: inj.bodyPart,
    pain: Math.round(inj.pain),
    note: typeof inj.note === 'string' ? inj.note : undefined,
    updatedAt: typeof inj.updatedAt === 'string' && inj.updatedAt ? inj.updatedAt : new Date().toISOString()
  };
}

function validateDailyRecord(raw: unknown, idx: number): DailyEntry {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Ugyldig dagsregistrering på rad ${idx + 1}`);
  }
  const d = raw as Partial<DailyEntry>;
  if (typeof d.id !== 'string' || !d.id.trim()) {
    throw new Error(`Dagsregistrering på rad ${idx + 1} mangler gyldig id`);
  }
  if (!isValidIsoDate(d.date)) {
    throw new Error(`Dagsregistrering på rad ${idx + 1} har ugyldig dato`);
  }
  if (d.sleepScore != null && !isFiniteInRange(d.sleepScore, 1, 10)) {
    throw new Error(`Dagsregistrering ${d.date} har ugyldig søvnkvalitet (1–10)`);
  }
  if (d.sleepHours != null && !isFiniteInRange(d.sleepHours, 0, 12)) {
    throw new Error(`Dagsregistrering ${d.date} har ugyldig søvnlengde (0–12 timer)`);
  }
  if (d.nutritionScore != null && !isFiniteInRange(d.nutritionScore, 1, 10)) {
    throw new Error(`Dagsregistrering ${d.date} har ugyldig næringskvalitet (1–10)`);
  }
  return {
    id: d.id,
    date: d.date,
    sleepScore: d.sleepScore != null ? Math.round(d.sleepScore) : undefined,
    sleepHours: d.sleepHours != null ? Math.round(d.sleepHours) : undefined,
    nutritionScore: d.nutritionScore != null ? Math.round(d.nutritionScore) : undefined,
    restDay: Boolean(d.restDay),
    note: typeof d.note === 'string' ? d.note : undefined,
    updatedAt: typeof d.updatedAt === 'string' && d.updatedAt ? d.updatedAt : new Date().toISOString()
  };
}

/** Parser og validerer JSON-backup (v4 direkte, eller konverterer eldre v1–v3 backups deterministisk). */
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
      sessions: parsed.sessions.map((s: unknown, i: number) => validateSessionRecord(s, i)),
      injuries: parsed.injuries.map((inj: unknown, i: number) => validateInjuryRecord(inj, i)),
      dailyEntries: parsed.dailyEntries.map((d: unknown, i: number) => validateDailyRecord(d, i))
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
      if (!entry || !isValidIsoDate(entry.date)) {
        throw new Error('Eldre backup inneholder en post med ugyldig dato');
      }
      let seq = 0;
      const converted = convertLegacyDayEntry(entry, () =>
        deterministicUuid(`legacy-v${parsed.version}:${entry.date}:${seq++}`)
      );
      sessions.push(...converted.sessions.map((s, i) => validateSessionRecord(s, i)));
      injuries.push(...converted.injuries.map((inj, i) => validateInjuryRecord(inj, i)));
      dailyEntries.push(validateDailyRecord(converted.dailyEntry, 0));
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

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

function csvCell(raw: string): string {
  const safe = FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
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
  const rows: string[] = [header.map(csvCell).join(';')];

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

    // Egen «Dag»-rad når dagsdata finnes, slik at søvn/næring ikke dupliseres
    // per økt/skade og daglig notat aldri går tapt.
    const hasDailyRow =
      daily != null &&
      (sleepScore !== '' ||
        sleepHours !== '' ||
        nutrition !== '' ||
        restDay !== '' ||
        Boolean(daily.note?.trim()) ||
        (daySessions.length === 0 && dayInjuries.length === 0));

    if (hasDailyRow) {
      rows.push(
        [date, weekday, 'Dag', '', '', '', '', sleepScore, sleepHours, nutrition, restDay, daily?.note ?? '']
          .map((v) => csvCell(String(v)))
          .join(';')
      );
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
          '',
          '',
          '',
          '',
          s.note ?? ''
        ]
          .map((v) => csvCell(String(v)))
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
          '',
          '',
          '',
          '',
          inj.note ?? ''
        ]
          .map((v) => csvCell(String(v)))
          .join(';')
      );
    }
  }

  return '\uFEFF' + rows.join('\r\n');
}

export function exportCsv(data: V2Data, categories: Category[] = []): void {
  const date = new Date().toISOString().slice(0, 10);
  const blob = new Blob([encodeUtf8(buildCsv(data, categories))], {
    type: 'text/csv;charset=utf-8'
  });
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
// Deling med trener / fysioterapeut (tidsrom, sammendrag, sanert JSON, Excel .xlsx, Share API)
// ---------------------------------------------------------------------------

export type ExportMode = 'full' | 'simplified';
export type ExportRangePreset = '7d' | '30d' | '90d' | 'all' | 'custom';
export type ShareFormat = 'xlsx' | 'csv' | 'json' | 'text';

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

/**
 * Bygger komplett Excel-arbeidsbok (.xlsx) med fire separate ark:
 * Økter, Dagslogg, Skader og Sammendrag — uten bruker-id, e-post eller synk-metadata.
 */
export function buildFullXlsx(
  data: V2Data,
  categories: Category[] = [],
  options?: ShareOptions
): Uint8Array<ArrayBuffer> {
  const { sessionsByDate } = groupV2ByDate(data);

  const sessionRows: XlsxCellValue[][] = [
    ['Dato', 'Ukedag', 'Aktivitet', 'RPE (1-10)', 'Varighet (min)', 'sRPE (AU)', 'Kommentar'],
    ...[...data.sessions]
      .sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt))
      .map((s): XlsxCellValue[] => [
        s.date,
        formatDayLong(s.date).split(' ')[0],
        activityLabel(categories, s.activity),
        s.rpe,
        s.durationMin != null ? s.durationMin : null,
        s.durationMin && s.durationMin > 0 ? sessionLoadAU(s) : null,
        s.note ?? ''
      ])
  ];

  const dailyRows: XlsxCellValue[][] = [
    ['Dato', 'Ukedag', 'Søvn (1-10)', 'Søvn (timer)', 'Næring (1-10)', 'Hviledag', 'Kommentar'],
    ...[...data.dailyEntries]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d): XlsxCellValue[] => [
        d.date,
        formatDayLong(d.date).split(' ')[0],
        d.sleepScore ?? null,
        d.sleepHours ?? null,
        d.nutritionScore ?? null,
        isEffectiveRestDay(sessionsByDate.get(d.date) ?? [], d) ? 'Ja' : '',
        d.note ?? ''
      ])
  ];

  const injuryRows: XlsxCellValue[][] = [
    ['Dato', 'Ukedag', 'Kroppsdel', 'Smerte (1-10)', 'Kommentar'],
    ...[...data.injuries]
      .sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt))
      .map((inj): XlsxCellValue[] => [
        inj.date,
        formatDayLong(inj.date).split(' ')[0],
        bodyPartLabel(categories, inj.bodyPart),
        inj.pain,
        inj.note ?? ''
      ])
  ];

  const metrics = computeShareMetrics(data, categories, options);
  const period = formatPeriodLabel(options?.range, options?.preset);
  const summaryRows: XlsxCellValue[][] = [
    ['Nøkkeltall', 'Verdi'],
    ['Periode', period],
    ['Loggførte dager', metrics.loggedDays],
    ['Økter', metrics.sessionCount],
    ['Total varighet (min)', metrics.totalDurationMin],
    ['Hviledager', metrics.restDays],
    ['Total belastning (AU)', metrics.totalLoadAU],
    ['Vektet snitt-RPE', metrics.weightedAvgRpe],
    ['ACWR', metrics.acwr.ratio !== null ? Math.round(metrics.acwr.ratio * 100) / 100 : null],
    ['ACWR-sone', metrics.acwr.label],
    [
      'Snitt søvn (1-10)',
      metrics.avgSleepScore !== null ? Math.round(metrics.avgSleepScore * 10) / 10 : null
    ],
    [
      'Snitt søvn (timer)',
      metrics.avgSleepHours !== null ? Math.round(metrics.avgSleepHours * 10) / 10 : null
    ],
    [
      'Snitt næring (1-10)',
      metrics.avgNutritionScore !== null ? Math.round(metrics.avgNutritionScore * 10) / 10 : null
    ],
    ['Skaderegistreringer', metrics.injuryCount],
    ['Maks smerte (1-10)', metrics.maxPain > 0 ? metrics.maxPain : null]
  ];

  return buildXlsx([
    { name: 'Økter', rows: sessionRows },
    { name: 'Dagslogg', rows: dailyRows },
    { name: 'Skader', rows: injuryRows },
    { name: 'Sammendrag', rows: summaryRows }
  ]);
}

/**
 * Bygger forenklet Excel-arbeidsbok (.xlsx) med én dag per rad, tilsvarende
 * «Loggtabell» på Statistikk-siden, for valgt datointervall.
 */
export function buildSimplifiedXlsx(
  data: V2Data,
  range: DateRange,
  now: Date = new Date()
): Uint8Array<ArrayBuffer> {
  const rows = logTableRowsForRange(data, range, now);
  const sheetRows: XlsxCellValue[][] = [
    ['Dato', 'Dag', 'Tid (t)', 'RPE', 'sRPE (AU)', 'Søvn (1-10)', 'Søvn (timer)', 'Næring (1-10)', 'Smerte'],
    ...rows.map((r): XlsxCellValue[] => [
      r.date,
      r.weekday,
      r.restDay
        ? 'Hvile'
        : r.durationHours !== null
          ? Math.round(r.durationHours * 10) / 10
          : null,
      r.weightedRpe,
      r.loadAU,
      r.sleepScore,
      r.sleepHours,
      r.nutritionScore,
      r.pain > 0 ? r.pain : null
    ])
  ];

  return buildXlsx([{ name: 'Loggtabell', rows: sheetRows }]);
}

export function buildShareFilename(
  format: 'xlsx' | 'csv' | 'json',
  preset: ExportRangePreset,
  range: DateRange,
  now: Date = new Date(),
  mode: ExportMode = 'full'
): string {
  const today = todayISO(now);
  const prefix = mode === 'simplified' ? 'belast-forenklet' : 'belast';
  if (preset === 'all') return `${prefix}-${today}.${format}`;
  if (preset === '7d' || preset === '30d' || preset === '90d') {
    return `${prefix}-siste-${preset}-${today}.${format}`;
  }
  return `${prefix}-${range.from ?? 'start'}-til-${range.to ?? today}.${format}`;
}

export function canUseWebShareText(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export function canUseWebShareFiles(mimeType = XLSX_MIME_TYPE): boolean {
  if (!canUseWebShareText() || typeof navigator.canShare !== 'function' || typeof File === 'undefined') {
    return false;
  }
  try {
    const ext = mimeType.includes('spreadsheetml')
      ? 'xlsx'
      : mimeType.includes('json')
        ? 'json'
        : 'csv';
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
  mode?: ExportMode;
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
    mode = 'full',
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

  if (mode === 'full' && format === 'text') {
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

  const fileFormat: 'xlsx' | 'csv' | 'json' =
    mode === 'simplified' || format === 'text' ? 'xlsx' : format;
  let bytes: Uint8Array<ArrayBuffer>;
  let mimeType: string;

  if (fileFormat === 'xlsx') {
    bytes =
      mode === 'simplified'
        ? buildSimplifiedXlsx(data, range, now)
        : buildFullXlsx(data, categories, { range, preset, now, fullDataForAcwr: fullData });
    mimeType = XLSX_MIME_TYPE;
  } else if (fileFormat === 'csv') {
    bytes = encodeUtf8(buildCsv(data, categories));
    mimeType = 'text/csv;charset=utf-8';
  } else {
    bytes = encodeUtf8(
      JSON.stringify(
        buildShareJson(data, categories, { range, preset, now, fullDataForAcwr: fullData }),
        null,
        2
      )
    );
    mimeType = 'application/json;charset=utf-8';
  }

  const filename = buildShareFilename(fileFormat, preset, range, now, mode);
  const blob = new Blob([bytes], { type: mimeType });

  if (
    !forceDownload &&
    canUseWebShareText() &&
    typeof navigator.canShare === 'function' &&
    typeof File !== 'undefined'
  ) {
    const file = new File([blob], filename, { type: mimeType });
    let canWithText: boolean;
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
