import type { Category, DailyEntry, DayEntry, InjuryEntry, SessionEntry, V2Data } from './types';
import { categoryLabel } from './categories';
import { formatDayLong } from './dates';
import { convertLegacyDayEntry } from './migrationSplit';
import { groupV2ByDate, isEffectiveRestDay } from './completeness';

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
