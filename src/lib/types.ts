/**
 * Aktivitetstyper og kroppsdeler lagres som fritekst-nøkler (string) i loggen.
 * Etikettene og hvilke valg som finnes styres av brukerens kategorier
 * (se lib/categories.ts og tabellen `categories` i Supabase).
 */

export type ActivityType = string;
export type BodyPart = string;

/** Nøkkel for innebygd systemkategori: hviledag (beholdes for bakoverkompatibilitet / v1-import). */
export const REST_DAY = 'hviledag';
export const REST_DAY_LABEL = 'Hviledag';

export type CategoryKind = 'activity' | 'body_part';

export interface Category {
  id?: number; // lokal id
  userId?: string; // settes ved synk
  kind: CategoryKind;
  key: string; // stabil nøkkel brukt i loggen, f.eks. "kamp_akademi"
  label: string; // visningsnavn, f.eks. "Kamp – akademi"
  sortOrder: number;
  active: boolean; // false = "utdatert"/fjernet — beholdes for historikk
  dirty?: boolean; // lokal endring ikke ennå pushet til skyen
  updatedAt: string; // ISO — sist-skrevet-vinner ved synk
}

/** Én enkelt treningsøkt (tabellen `belast.sessions`). Flere per dag mulig. */
export interface SessionEntry {
  id: string; // klient-generert uuid
  date: string; // yyyy-MM-dd
  activity: ActivityType;
  rpe: number; // 1–10
  durationMin?: number; // minutter (valgfritt)
  note?: string;
  updatedAt: string; // ISO
}

/** Én skade/vondt-registrering (tabellen `belast.injuries`). Flere per dag mulig. */
export interface InjuryEntry {
  id: string; // klient-generert uuid
  date: string; // yyyy-MM-dd
  bodyPart: BodyPart;
  pain: number; // 1–10
  note?: string;
  updatedAt: string; // ISO
}

/** Én dagsregistrering per bruker per dag (tabellen `belast.daily_entries`). */
export interface DailyEntry {
  id: string; // uuid (eller deterministisk fra migrering)
  date: string; // yyyy-MM-dd (unik per bruker)
  sleepScore?: number; // 1–10, søvnkvalitet
  sleepHours?: number; // 0–12, hele timer
  nutritionScore?: number; // 1–10, næringskvalitet
  restDay: boolean; // eksplisitt hviledag (kun gyldig når dagen har 0 økter)
  note?: string;
  updatedAt: string; // ISO
}

/** Samlet v2-datasett i minnet. */
export interface V2Data {
  sessions: SessionEntry[];
  injuries: InjuryEntry[];
  dailyEntries: DailyEntry[];
}

// ---------------------------------------------------------------------------
// Legacy v1-typer (kun beholdt for import av eldre JSON-backups v1–v3)
// ---------------------------------------------------------------------------

export interface PainEntry {
  bodyPart: BodyPart;
  level: number; // 1-10
  note?: string;
}

export interface DayEntry {
  id: string; // yyyy-MM-dd, én post per dag
  date: string;
  activities: ActivityType[];
  load: number | null; // 1-10, opplevd belastning; null = ingen belastning (f.eks. hviledag)
  durationMin?: number;
  sleepScore?: number; // 1-10
  nutritionScore?: number; // 1-10
  pains: PainEntry[];
  note?: string;
  updatedAt: string; // ISO
}

export interface AppSettings {
  theme: 'dark' | 'light';
  missingDayStartDate?: string;
  lastDurationByActivity?: Record<string, number>;
}

export type StatsWindow = 7 | 30 | 90 | 'all';
