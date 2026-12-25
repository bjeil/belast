/**
 * Aktivitetstyper og kroppsdeler lagres som fritekst-nøkler (string) i loggen.
 * Etikettene og hvilke valg som finnes styres av brukerens kategorier
 * (se lib/categories.ts og tabellen `categories` i Supabase).
 */

export type ActivityType = string;
export type BodyPart = string;

/** Nøkkel for innebygd systemkategori: hviledag (kan ikke fjernes). */
export const REST_DAY = 'hviledag';
export const REST_DAY_LABEL = 'Hviledag';

export type CategoryKind = 'activity' | 'body_part';

export interface Category {
  id?: number; // lokal Dexie-id (auto)
  userId?: string; // settes ved synk
  kind: CategoryKind;
  key: string; // stabil nøkkel brukt i loggen, f.eks. "kamp_akademi"
  label: string; // visningsnavn, f.eks. "Kamp – akademi"
  sortOrder: number;
  active: boolean; // false = "utdatert"/fjernet — beholdes for historikk
  dirty?: boolean; // lokal endring ikke ennå pushet til skyen
  updatedAt: string; // ISO — sist-skrevet-vinner ved synk
}

export interface PainEntry {
  bodyPart: BodyPart;
  level: number; // 1-10
  note?: string;
}

export interface DayEntry {
  id: string; // yyyy-MM-dd, én post per dag
  date: string;
  activities: ActivityType[];
  load: number | null; // 1-10, opplevd belastning (sRPE); null = ingen belastning (f.eks. hviledag)
  durationMin?: number;
  sleepScore?: number; // 1-10, søvnkvalitet (valgfritt)
  nutritionScore?: number; // 1-10, næring/kosthold (valgfritt)
  pains: PainEntry[];
  note?: string;
  updatedAt: string; // ISO-tidsstempel
}

export interface AppSettings {
  theme: 'dark' | 'light';
}

export type StatsWindow = 7 | 30 | 90 | 'all';
