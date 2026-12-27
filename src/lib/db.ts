import Dexie, { type Table } from 'dexie';
import type { AppSettings, DailyEntry, InjuryEntry, SessionEntry, V2Data } from './types';
import { makeUuid } from './migrationSplit';

export type SyncEntityType = 'session' | 'injury' | 'daily';

export interface KeyValueRow {
  key: string;
  value: unknown;
}

/** Synk-metadata per entitet (v2). */
export interface SyncMetaRow {
  key: string; // `${entityType}:${entityId}` (for daily er entityId = date)
  entityType: SyncEntityType;
  entityId: string;
  syncedAt: string; // ISO
  dirty: boolean;
  deleted: boolean;
}

/** Arkivert konflikt (sist-skrevet-vinner). */
export interface ConflictRow {
  id?: number;
  entityType: SyncEntityType;
  date: string;
  detectedAt: string;
  localSummary: string;
  cloudSummary: string;
  resolution: 'local' | 'cloud';
}

export const metaKey = (entityType: SyncEntityType, entityId: string): string =>
  `${entityType}:${entityId}`;

class BelastV2DB extends Dexie {
  sessions!: Table<SessionEntry, string>;
  injuries!: Table<InjuryEntry, string>;
  dailyEntries!: Table<DailyEntry, string>;
  syncMeta!: Table<SyncMetaRow, string>;
  kv!: Table<KeyValueRow, string>;
  conflicts!: Table<ConflictRow, number>;

  constructor() {
    // Nytt databasenavn så v2 aldri blokkeres av en åpen v1 IndexedDB-instans
    super('belast_v2');
    this.version(1).stores({
      sessions: 'id, date, updatedAt',
      injuries: 'id, date, updatedAt',
      dailyEntries: 'date, id, updatedAt',
      syncMeta: 'key, entityType, entityId, dirty',
      kv: 'key',
      conflicts: '++id, entityType, date, detectedAt'
    });
  }
}

export const db = new BelastV2DB();

db.on('blocked', () => {
  console.warn(
    '[belast] IndexedDB-oppgradering blokkert av en annen instans — lukk andre faner/PWA og last siden på nytt.'
  );
});

export async function initDatabase(): Promise<void> {
  try {
    await db.open();
  } catch (e) {
    if (e instanceof Error && e.name === 'VersionError') {
      console.warn('[belast] Lokal database hadde nyere versjon — nullstiller. Data hentes fra skyen.');
      await db.delete();
      await db.open();
    } else {
      throw e;
    }
  }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export async function getAllSessions(): Promise<SessionEntry[]> {
  const rows = await db.sessions.toArray();
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt));
}

export async function getSessionsByDate(date: string): Promise<SessionEntry[]> {
  const rows = await db.sessions.where('date').equals(date).toArray();
  return rows.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

/**
 * Lagre en økt lokalt. Hvis dagen tidligere var markert som hviledag,
 * fjernes hviledag automatisk i samme transaksjon.
 */
export async function saveSession(session: SessionEntry): Promise<SessionEntry> {
  const now = new Date().toISOString();
  const saved: SessionEntry = { ...session, updatedAt: now };

  await db.transaction('rw', db.sessions, db.dailyEntries, db.syncMeta, async () => {
    await db.sessions.put(saved);
    await db.syncMeta.put({
      key: metaKey('session', saved.id),
      entityType: 'session',
      entityId: saved.id,
      syncedAt: '',
      dirty: true,
      deleted: false
    });

    const daily = await db.dailyEntries.get(saved.date);
    if (daily?.restDay) {
      const updatedDaily: DailyEntry = { ...daily, restDay: false, updatedAt: now };
      await db.dailyEntries.put(updatedDaily);
      await db.syncMeta.put({
        key: metaKey('daily', saved.date),
        entityType: 'daily',
        entityId: saved.date,
        syncedAt: '',
        dirty: true,
        deleted: false
      });
    }
  });

  return saved;
}

export async function deleteSession(id: string): Promise<void> {
  await db.transaction('rw', db.sessions, db.syncMeta, async () => {
    await db.sessions.delete(id);
    await db.syncMeta.put({
      key: metaKey('session', id),
      entityType: 'session',
      entityId: id,
      syncedAt: '',
      dirty: true,
      deleted: true
    });
  });
}

// ---------------------------------------------------------------------------
// Injuries
// ---------------------------------------------------------------------------

export async function getAllInjuries(): Promise<InjuryEntry[]> {
  const rows = await db.injuries.toArray();
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt));
}

export async function getInjuriesByDate(date: string): Promise<InjuryEntry[]> {
  const rows = await db.injuries.where('date').equals(date).toArray();
  return rows.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
}

export async function saveInjury(injury: InjuryEntry): Promise<InjuryEntry> {
  const saved: InjuryEntry = { ...injury, updatedAt: new Date().toISOString() };
  await db.transaction('rw', db.injuries, db.syncMeta, async () => {
    await db.injuries.put(saved);
    await db.syncMeta.put({
      key: metaKey('injury', saved.id),
      entityType: 'injury',
      entityId: saved.id,
      syncedAt: '',
      dirty: true,
      deleted: false
    });
  });
  return saved;
}

export async function deleteInjury(id: string): Promise<void> {
  await db.transaction('rw', db.injuries, db.syncMeta, async () => {
    await db.injuries.delete(id);
    await db.syncMeta.put({
      key: metaKey('injury', id),
      entityType: 'injury',
      entityId: id,
      syncedAt: '',
      dirty: true,
      deleted: true
    });
  });
}

// ---------------------------------------------------------------------------
// Daily entries
// ---------------------------------------------------------------------------

export async function getAllDailyEntries(): Promise<DailyEntry[]> {
  const rows = await db.dailyEntries.toArray();
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

export async function getDailyEntry(date: string): Promise<DailyEntry | undefined> {
  return db.dailyEntries.get(date);
}

/**
 * Lagre dagsregistrering lokalt. Sikrer at restDay aldri lagres som true
 * dersom det finnes økter på samme dato.
 */
export async function saveDailyEntry(entry: DailyEntry): Promise<DailyEntry> {
  const now = new Date().toISOString();
  let saved!: DailyEntry;
  await db.transaction('rw', db.sessions, db.dailyEntries, db.syncMeta, async () => {
    const existingSessions = await db.sessions.where('date').equals(entry.date).count();
    const restDay = existingSessions > 0 ? false : Boolean(entry.restDay);
    saved = {
      ...entry,
      id: entry.id || makeUuid(),
      restDay,
      updatedAt: now
    };
    await db.dailyEntries.put(saved);
    await db.syncMeta.put({
      key: metaKey('daily', saved.date),
      entityType: 'daily',
      entityId: saved.date,
      syncedAt: '',
      dirty: true,
      deleted: false
    });
  });
  return saved;
}

/**
 * Sett eller fjern hviledag for en dato.
 * Returnerer false uten å lagre dersom restDay=true og dagen allerede har økter.
 */
export async function setRestDay(date: string, restDay: boolean): Promise<boolean> {
  const now = new Date().toISOString();
  let ok = true;
  await db.transaction('rw', db.sessions, db.dailyEntries, db.syncMeta, async () => {
    if (restDay) {
      const sessionCount = await db.sessions.where('date').equals(date).count();
      if (sessionCount > 0) {
        ok = false;
        return;
      }
    }
    const existing = await db.dailyEntries.get(date);
    const updated: DailyEntry = existing
      ? { ...existing, restDay, updatedAt: now }
      : {
          id: makeUuid(),
          date,
          restDay,
          updatedAt: now
        };
    await db.dailyEntries.put(updated);
    await db.syncMeta.put({
      key: metaKey('daily', date),
      entityType: 'daily',
      entityId: date,
      syncedAt: '',
      dirty: true,
      deleted: false
    });
  });
  return ok;
}

export async function deleteDailyEntry(date: string): Promise<void> {
  await db.transaction('rw', db.dailyEntries, db.syncMeta, async () => {
    await db.dailyEntries.delete(date);
    await db.syncMeta.put({
      key: metaKey('daily', date),
      entityType: 'daily',
      entityId: date,
      syncedAt: '',
      dirty: true,
      deleted: true
    });
  });
}

// ---------------------------------------------------------------------------
// Aggregat, import & synk-metadata
// ---------------------------------------------------------------------------

export async function getAllV2Data(): Promise<V2Data> {
  const [sessions, injuries, dailyEntries] = await Promise.all([
    getAllSessions(),
    getAllInjuries(),
    getAllDailyEntries()
  ]);
  return { sessions, injuries, dailyEntries };
}

export async function clearAllV2Data(): Promise<void> {
  await db.transaction(
    'rw',
    [db.sessions, db.injuries, db.dailyEntries, db.syncMeta, db.conflicts],
    async () => {
      await db.sessions.clear();
      await db.injuries.clear();
      await db.dailyEntries.clear();
      await db.syncMeta.clear();
      await db.conflicts.clear();
    }
  );
}

export async function getDirtySyncMeta(): Promise<SyncMetaRow[]> {
  return db.syncMeta.filter((m) => m.dirty).toArray();
}

export async function getSyncMeta(
  entityType: SyncEntityType,
  entityId: string
): Promise<SyncMetaRow | undefined> {
  return db.syncMeta.get(metaKey(entityType, entityId));
}

export async function markSynced(
  entityType: SyncEntityType,
  entityId: string,
  deleted = false
): Promise<void> {
  await db.syncMeta.put({
    key: metaKey(entityType, entityId),
    entityType,
    entityId,
    syncedAt: new Date().toISOString(),
    dirty: false,
    deleted
  });
}

export async function hardDeleteEntity(
  entityType: SyncEntityType,
  entityId: string
): Promise<void> {
  if (entityType === 'session') await db.sessions.delete(entityId);
  else if (entityType === 'injury') await db.injuries.delete(entityId);
  else await db.dailyEntries.delete(entityId);
  await db.syncMeta.delete(metaKey(entityType, entityId));
}

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const row = await db.kv.get(key);
  return (row?.value as T) ?? fallback;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await db.kv.put({ key, value });
}

export async function importBackupBulk(data: V2Data): Promise<void> {
  await db.transaction('rw', db.sessions, db.injuries, db.dailyEntries, db.syncMeta, async () => {
    const sessionDates = new Set<string>();
    const metaRows: SyncMetaRow[] = [];

    const sessionsToPut: SessionEntry[] = data.sessions.map((s) => {
      sessionDates.add(s.date);
      const id = s.id || makeUuid();
      const updatedAt = s.updatedAt || new Date().toISOString();
      metaRows.push({
        key: metaKey('session', id),
        entityType: 'session',
        entityId: id,
        syncedAt: '',
        dirty: true,
        deleted: false
      });
      return { ...s, id, updatedAt };
    });

    const injuriesToPut: InjuryEntry[] = data.injuries.map((inj) => {
      const id = inj.id || makeUuid();
      const updatedAt = inj.updatedAt || new Date().toISOString();
      metaRows.push({
        key: metaKey('injury', id),
        entityType: 'injury',
        entityId: id,
        syncedAt: '',
        dirty: true,
        deleted: false
      });
      return { ...inj, id, updatedAt };
    });

    const existingSessions = await db.sessions.toArray();
    for (const s of existingSessions) sessionDates.add(s.date);

    const dailyToPut: DailyEntry[] = data.dailyEntries.map((d) => {
      const id = d.id || makeUuid();
      const updatedAt = d.updatedAt || new Date().toISOString();
      const restDay = sessionDates.has(d.date) ? false : Boolean(d.restDay);
      metaRows.push({
        key: metaKey('daily', d.date),
        entityType: 'daily',
        entityId: d.date,
        syncedAt: '',
        dirty: true,
        deleted: false
      });
      return { ...d, id, restDay, updatedAt };
    });

    if (sessionsToPut.length > 0) await db.sessions.bulkPut(sessionsToPut);
    if (injuriesToPut.length > 0) await db.injuries.bulkPut(injuriesToPut);
    if (dailyToPut.length > 0) await db.dailyEntries.bulkPut(dailyToPut);
    if (metaRows.length > 0) await db.syncMeta.bulkPut(metaRows);
  });
}

export async function getSettings(): Promise<AppSettings> {
  const stored = await kvGet<Partial<AppSettings>>('settings', {});
  return { theme: 'dark', ...stored };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await kvSet('settings', settings);
}

export async function addConflict(row: Omit<ConflictRow, 'id'>): Promise<void> {
  await db.conflicts.add(row);
}

export async function getConflicts(): Promise<ConflictRow[]> {
  return db.conflicts.orderBy('detectedAt').reverse().toArray();
}

export async function clearConflicts(): Promise<void> {
  await db.conflicts.clear();
}
