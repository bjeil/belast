import { supabase } from './supabase';
import { getCachedUserId } from './auth';
import {
  addConflict,
  db,
  getDirtySyncMeta,
  getSyncMeta,
  hardDeleteEntity,
  kvGet,
  kvSet,
  markSynced
} from './db';
import {
  getCategoryRow,
  getDirtyCategories,
  markCategorySynced,
  markDefaultCategoriesDirty,
  saveCategoryRowFromCloud
} from './categories';
import {
  categoryToRow,
  dailyToRow,
  injuryToRow,
  rowToCategory,
  rowToDaily,
  rowToInjury,
  rowToSession,
  sameCategoryContent,
  sameDailyContent,
  sameInjuryContent,
  sameSessionContent,
  sessionToRow,
  type CategoryRow,
  type DailyEntryRow,
  type InjuryRow,
  type SessionRow
} from './supabaseTypes';
import type { Category, DailyEntry, InjuryEntry, SessionEntry, V2Data } from './types';

/**
 * Lokal-first synkronisering for Belast v2 (sessions, injuries, daily_entries, categories).
 * Eksisterende v1-tabeller (day_entries) røres aldri ved vanlig synk.
 */

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: string | null;
  lastError: string | null;
  pendingPush: number;
  /** Økes kun når synk faktisk endrer lokale data fra skyen. */
  dataVersion: number;
}

type Listener = (state: SyncState) => void;

const LAST_SYNC_KEY = 'sync:lastSyncAt';
const SYNC_TIMEOUT_MS = 20_000;
const PAGE_SIZE = 1000;
const UPSERT_CHUNK_SIZE = 100;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    }),
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} tidsavbrutt etter ${ms / 1000} s`)),
        ms
      );
    })
  ]);
}

function friendlySyncError(scope: string, rawMsg: string): string {
  if (rawMsg.includes('42P01') || /relation .* does not exist/i.test(rawMsg)) {
    return `${scope}: tabell mangler i skyen — kjør supabase/migrations/005_v2_tables.sql`;
  }
  if (rawMsg.includes('42501') || /permission denied/i.test(rawMsg)) {
    return `${scope}: mangler tilgang (RLS) — sjekk policyer i Supabase`;
  }
  if (/JWT|auth|401|403/i.test(rawMsg)) {
    return `${scope}: ikke logget inn — logg ut og inn igjen`;
  }
  return `${scope}: ${rawMsg}`;
}

/** Henter alle rader på tvers av PostgREST sin 1 000-radersgrense. */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  errorLabel: string
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await fetchPage(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`${errorLabel}: ${error.message}`);
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

class SyncManager {
  private state: SyncState = {
    status: 'idle',
    lastSyncAt: null,
    lastError: null,
    pendingPush: 0,
    dataVersion: 0
  };
  private listeners = new Set<Listener>();
  private syncing = false;
  private resyncRequested = false;
  private initialized = false;
  private realtimeChannel: ReturnType<typeof supabase.channel> | null = null;
  private onlineHandler = () => void this.sync();
  private offlineHandler = () => {
    void this.countPending().then((pendingPush) => {
      this.setState({ status: 'offline', pendingPush });
    });
  };

  async init(): Promise<void> {
    // Idempotent: rydd opp eksisterende lyttere/kanaler før ny oppsett
    this.destroy();
    this.initialized = true;
    this.state.lastSyncAt = await kvGet<string | null>(LAST_SYNC_KEY, null);
    this.state.pendingPush = await this.countPending();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onlineHandler);
      window.addEventListener('offline', this.offlineHandler);
    }
    this.subscribeRealtime();
  }

  destroy(): void {
    this.initialized = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      window.removeEventListener('offline', this.offlineHandler);
    }
    if (this.realtimeChannel) {
      supabase.removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  getState(): SyncState {
    return { ...this.state };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  private setState(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.getState());
  }

  private async countPending(): Promise<number> {
    const entities = (await getDirtySyncMeta()).length;
    const cats = (await getDirtyCategories()).length;
    return entities + cats;
  }

  async sync(): Promise<void> {
    if (this.syncing) {
      this.resyncRequested = true;
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const pendingPush = await this.countPending();
      this.setState({ status: 'offline', pendingPush });
      return;
    }

    const userId = await getCachedUserId();
    if (!userId) return;

    this.syncing = true;
    this.setState({ status: 'syncing', lastError: null });
    const softErrors: string[] = [];
    let cloudChanged = false;

    try {
      await withTimeout(
        (async () => {
          // Pull FØR push slik at LWW-konfliktløsning virker symmetrisk i begge retninger
          if (await this.pullSessions(userId)) cloudChanged = true;
          if (await this.pullInjuries(userId)) cloudChanged = true;
          if (await this.pullDailyEntries(userId)) cloudChanged = true;

          await this.pushSessions(userId);
          await this.pushInjuries(userId);
          await this.pushDailyEntries(userId);

          try {
            const catPull = await this.pullCategories(userId);
            if (catPull.changed) cloudChanged = true;
            if (catPull.cloudCount === 0) {
              // Første synk for en helt ny konto uten kategorier i skyen: push standarder
              await markDefaultCategoriesDirty();
            }
            await this.pushCategories(userId);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.warn('[belast] Kategorisynk feilet (ikke kritisk):', e);
            softErrors.push(friendlySyncError('Kategorier', msg));
          }
        })(),
        SYNC_TIMEOUT_MS,
        'Synkronisering'
      );
      const now = new Date().toISOString();
      await kvSet(LAST_SYNC_KEY, now);
      this.setState({
        status: softErrors.length > 0 ? 'error' : 'idle',
        lastSyncAt: now,
        lastError: softErrors.length > 0 ? softErrors.join(' · ') : null,
        pendingPush: await this.countPending(),
        dataVersion: cloudChanged ? this.state.dataVersion + 1 : this.state.dataVersion
      });
    } catch (e) {
      this.setState({
        status: 'error',
        lastError: e instanceof Error ? friendlySyncError('Synk', e.message) : 'Ukjent synkfeil',
        pendingPush: await this.countPending(),
        dataVersion: cloudChanged ? this.state.dataVersion + 1 : this.state.dataVersion
      });
    } finally {
      this.syncing = false;
      if (this.resyncRequested) {
        this.resyncRequested = false;
        void this.sync();
      }
    }
  }

  private async upsertInChunks(table: 'sessions' | 'injuries' | 'daily_entries', rows: Record<string, unknown>[], onConflict: string, label: string): Promise<void> {
    for (let i = 0; i < rows.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK_SIZE);
      const { error } = await supabase.from(table).upsert(chunk, { onConflict });
      if (error) throw new Error(`Push ${label} feilet: ${error.message}`);
    }
  }

  private async pushSessions(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'session');
    const upserts: SessionRow[] = [];
    const upsertIds: string[] = [];

    for (const meta of dirty) {
      if (meta.deleted) {
        const now = new Date().toISOString();
        const { error } = await supabase
          .from('sessions')
          .update({ deleted: true, updated_at: now })
          .eq('id', meta.entityId)
          .eq('user_id', userId);
        if (error) throw new Error(`Push slett økt feilet: ${error.message}`);
        await markSynced('session', meta.entityId, true);
        continue;
      }
      const session = await db.sessions.get(meta.entityId);
      if (!session) {
        await markSynced('session', meta.entityId, true);
        continue;
      }
      upserts.push(sessionToRow(session, userId));
      upsertIds.push(meta.entityId);
    }

    if (upserts.length > 0) {
      await this.upsertInChunks('sessions', upserts as unknown as Record<string, unknown>[], 'id', 'økter');
      for (const id of upsertIds) await markSynced('session', id, false);
    }
  }

  private async pushInjuries(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'injury');
    const upserts: InjuryRow[] = [];
    const upsertIds: string[] = [];

    for (const meta of dirty) {
      if (meta.deleted) {
        const now = new Date().toISOString();
        const { error } = await supabase
          .from('injuries')
          .update({ deleted: true, updated_at: now })
          .eq('id', meta.entityId)
          .eq('user_id', userId);
        if (error) throw new Error(`Push slett skade feilet: ${error.message}`);
        await markSynced('injury', meta.entityId, true);
        continue;
      }
      const injury = await db.injuries.get(meta.entityId);
      if (!injury) {
        await markSynced('injury', meta.entityId, true);
        continue;
      }
      upserts.push(injuryToRow(injury, userId));
      upsertIds.push(meta.entityId);
    }

    if (upserts.length > 0) {
      await this.upsertInChunks('injuries', upserts as unknown as Record<string, unknown>[], 'id', 'skader');
      for (const id of upsertIds) await markSynced('injury', id, false);
    }
  }

  private async pushDailyEntries(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'daily');
    const upserts: DailyEntryRow[] = [];
    const upsertDates: string[] = [];

    for (const meta of dirty) {
      if (meta.deleted) {
        const now = new Date().toISOString();
        const { error } = await supabase
          .from('daily_entries')
          .update({ deleted: true, updated_at: now })
          .eq('user_id', userId)
          .eq('date', meta.entityId);
        if (error) throw new Error(`Push slett dag feilet (${meta.entityId}): ${error.message}`);
        await markSynced('daily', meta.entityId, true);
        continue;
      }
      const entry = await db.dailyEntries.get(meta.entityId);
      if (!entry) {
        await markSynced('daily', meta.entityId, true);
        continue;
      }
      upserts.push(dailyToRow(entry, userId));
      upsertDates.push(meta.entityId);
    }

    if (upserts.length > 0) {
      await this.upsertInChunks(
        'daily_entries',
        upserts as unknown as Record<string, unknown>[],
        'user_id,date',
        'dagsregistreringer'
      );
      for (const date of upsertDates) await markSynced('daily', date, false);
    }
  }

  private async pullSessions(userId: string): Promise<boolean> {
    const data = await fetchAllPages<SessionRow>(
      (from, to) =>
        supabase
          .from('sessions')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      'Pull økter feilet'
    );

    let changed = false;
    for (const raw of data) {
      const cloud = rowToSession(raw);
      const meta = await getSyncMeta('session', raw.id);
      const local = await db.sessions.get(raw.id);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) {
          await hardDeleteEntity('session', raw.id);
          changed = true;
        }
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.sessions.put(cloud);
        await markSynced('session', raw.id, false);
        changed = true;
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) {
          if (!sameSessionContent(local, cloud)) {
            await addConflict({
              entityType: 'session',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `${local.activity} RPE ${local.rpe}`,
              cloudSummary: `${cloud.activity} RPE ${cloud.rpe}`,
              resolution: 'local'
            });
          }
          continue;
        }
        if (new Date(local.updatedAt) < new Date(raw.updated_at)) {
          if (!sameSessionContent(local, cloud)) {
            await addConflict({
              entityType: 'session',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `${local.activity} RPE ${local.rpe}`,
              cloudSummary: `${cloud.activity} RPE ${cloud.rpe}`,
              resolution: 'cloud'
            });
          }
          await db.sessions.put(cloud);
          await markSynced('session', raw.id, false);
          changed = true;
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.sessions.put(cloud);
        await markSynced('session', raw.id, false);
        changed = true;
      }
    }
    return changed;
  }

  private async pullInjuries(userId: string): Promise<boolean> {
    const data = await fetchAllPages<InjuryRow>(
      (from, to) =>
        supabase
          .from('injuries')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      'Pull skader feilet'
    );

    let changed = false;
    for (const raw of data) {
      const cloud = rowToInjury(raw);
      const meta = await getSyncMeta('injury', raw.id);
      const local = await db.injuries.get(raw.id);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) {
          await hardDeleteEntity('injury', raw.id);
          changed = true;
        }
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.injuries.put(cloud);
        await markSynced('injury', raw.id, false);
        changed = true;
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) {
          if (!sameInjuryContent(local, cloud)) {
            await addConflict({
              entityType: 'injury',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `${local.bodyPart} smerte ${local.pain}`,
              cloudSummary: `${cloud.bodyPart} smerte ${cloud.pain}`,
              resolution: 'local'
            });
          }
          continue;
        }
        if (new Date(local.updatedAt) < new Date(raw.updated_at)) {
          if (!sameInjuryContent(local, cloud)) {
            await addConflict({
              entityType: 'injury',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `${local.bodyPart} smerte ${local.pain}`,
              cloudSummary: `${cloud.bodyPart} smerte ${cloud.pain}`,
              resolution: 'cloud'
            });
          }
          await db.injuries.put(cloud);
          await markSynced('injury', raw.id, false);
          changed = true;
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.injuries.put(cloud);
        await markSynced('injury', raw.id, false);
        changed = true;
      }
    }
    return changed;
  }

  private async pullDailyEntries(userId: string): Promise<boolean> {
    const data = await fetchAllPages<DailyEntryRow>(
      (from, to) =>
        supabase
          .from('daily_entries')
          .select('*')
          .eq('user_id', userId)
          .order('date', { ascending: true })
          .range(from, to),
      'Pull dagsregistreringer feilet'
    );

    let changed = false;
    for (const raw of data) {
      const cloud = rowToDaily(raw);
      const meta = await getSyncMeta('daily', raw.date);
      const local = await db.dailyEntries.get(raw.date);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) {
          await hardDeleteEntity('daily', raw.date);
          changed = true;
        }
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.dailyEntries.put(cloud);
        await markSynced('daily', raw.date, false);
        changed = true;
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) {
          if (!sameDailyContent(local, cloud)) {
            await addConflict({
              entityType: 'daily',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `søvn ${local.sleepScore ?? '–'} / ${local.sleepHours ?? '–'}t, næring ${local.nutritionScore ?? '–'}`,
              cloudSummary: `søvn ${cloud.sleepScore ?? '–'} / ${cloud.sleepHours ?? '–'}t, næring ${cloud.nutritionScore ?? '–'}`,
              resolution: 'local'
            });
          }
          continue;
        }
        if (new Date(local.updatedAt) < new Date(raw.updated_at)) {
          if (!sameDailyContent(local, cloud)) {
            await addConflict({
              entityType: 'daily',
              date: raw.date,
              detectedAt: new Date().toISOString(),
              localSummary: `søvn ${local.sleepScore ?? '–'} / ${local.sleepHours ?? '–'}t, næring ${local.nutritionScore ?? '–'}`,
              cloudSummary: `søvn ${cloud.sleepScore ?? '–'} / ${cloud.sleepHours ?? '–'}t, næring ${cloud.nutritionScore ?? '–'}`,
              resolution: 'cloud'
            });
          }
          await db.dailyEntries.put(cloud);
          await markSynced('daily', raw.date, false);
          changed = true;
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.dailyEntries.put(cloud);
        await markSynced('daily', raw.date, false);
        changed = true;
      }
    }
    return changed;
  }

  private async pushCategories(userId: string): Promise<void> {
    const dirty = await getDirtyCategories();
    if (dirty.length === 0) return;
    const rows = dirty.map((cat) => categoryToRow(cat, userId));
    const { error } = await supabase
      .from('categories')
      .upsert(rows, { onConflict: 'user_id,kind,key' });
    if (error) {
      throw new Error(`Push kategorier feilet (${dirty.length}): ${error.message}`);
    }
    for (const cat of dirty) {
      await markCategorySynced(cat.kind, cat.key);
    }
  }

  private async pullCategories(userId: string): Promise<{ changed: boolean; cloudCount: number }> {
    const data = await fetchAllPages<CategoryRow>(
      (from, to) =>
        supabase
          .from('categories')
          .select('*')
          .eq('user_id', userId)
          .order('kind', { ascending: true })
          .order('key', { ascending: true })
          .range(from, to),
      'Pull kategorier feilet'
    );

    let changed = false;
    for (const raw of data) {
      const cloudCat = rowToCategory(raw);
      const local = await getCategoryRow(raw.kind, raw.key);
      if (!local) {
        await saveCategoryRowFromCloud(cloudCat);
        changed = true;
        continue;
      }
      if (local.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
      if (new Date(raw.updated_at) >= new Date(local.updatedAt) && !sameCategoryContent(local, cloudCat)) {
        await saveCategoryRowFromCloud(cloudCat);
        changed = true;
      }
    }
    return { changed, cloudCount: data.length };
  }

  async fullDownload(): Promise<{ imported: number; skipped: number }> {
    const userId = await getCachedUserId();
    if (!userId) throw new Error('Ikke logget inn');
    let imported = 0;
    let skipped = 0;

    const [sessData, injData, dailyData] = await Promise.all([
      fetchAllPages<SessionRow>(
        (from, to) => supabase.from('sessions').select('*').eq('user_id', userId).order('id', { ascending: true }).range(from, to),
        'Nedlasting økter feilet'
      ),
      fetchAllPages<InjuryRow>(
        (from, to) => supabase.from('injuries').select('*').eq('user_id', userId).order('id', { ascending: true }).range(from, to),
        'Nedlasting skader feilet'
      ),
      fetchAllPages<DailyEntryRow>(
        (from, to) => supabase.from('daily_entries').select('*').eq('user_id', userId).order('date', { ascending: true }).range(from, to),
        'Nedlasting dagsregistreringer feilet'
      )
    ]);

    for (const raw of sessData) {
      if (raw.deleted) continue;
      const meta = await getSyncMeta('session', raw.id);
      if (meta?.dirty) {
        skipped++;
        continue;
      }
      await db.sessions.put(rowToSession(raw));
      await markSynced('session', raw.id, false);
      imported++;
    }
    for (const raw of injData) {
      if (raw.deleted) continue;
      const meta = await getSyncMeta('injury', raw.id);
      if (meta?.dirty) {
        skipped++;
        continue;
      }
      await db.injuries.put(rowToInjury(raw));
      await markSynced('injury', raw.id, false);
      imported++;
    }
    for (const raw of dailyData) {
      if (raw.deleted) continue;
      const meta = await getSyncMeta('daily', raw.date);
      if (meta?.dirty) {
        skipped++;
        continue;
      }
      await db.dailyEntries.put(rowToDaily(raw));
      await markSynced('daily', raw.date, false);
      imported++;
    }
    await this.pullCategories(userId);
    this.setState({
      pendingPush: await this.countPending(),
      dataVersion: this.state.dataVersion + (imported > 0 ? 1 : 0)
    });
    return { imported, skipped };
  }

  /** Sletter KUN v2-tabeller (+ historikk og kategorier). day_entries-arkivet røres ALDRI. */
  async deleteAllCloudData(): Promise<void> {
    const { error } = await supabase.rpc('delete_all_my_v2_data');
    if (error) throw new Error(`Sletting i sky feilet: ${error.message}`);
  }

  /** Sletter ALLE data i skyen (både v2 og legacy-arkiv + historikk) — GDPR art. 17. */
  async deleteAllCloudDataIncludingArchive(): Promise<void> {
    const { error } = await supabase.rpc('delete_all_my_data');
    if (error) throw new Error(`Full sletting i sky feilet: ${error.message}`);
  }

  async exportCloudData(): Promise<V2Data & { categories: Category[] }> {
    const userId = await getCachedUserId();
    if (!userId) throw new Error('Ikke logget inn');
    const [sessData, injData, dailyData, catData] = await Promise.all([
      fetchAllPages<SessionRow>(
        (from, to) =>
          supabase
            .from('sessions')
            .select('*')
            .eq('user_id', userId)
            .eq('deleted', false)
            .order('date', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        'Eksport økter feilet'
      ),
      fetchAllPages<InjuryRow>(
        (from, to) =>
          supabase
            .from('injuries')
            .select('*')
            .eq('user_id', userId)
            .eq('deleted', false)
            .order('date', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        'Eksport skader feilet'
      ),
      fetchAllPages<DailyEntryRow>(
        (from, to) =>
          supabase
            .from('daily_entries')
            .select('*')
            .eq('user_id', userId)
            .eq('deleted', false)
            .order('date', { ascending: true })
            .range(from, to),
        'Eksport dagsregistreringer feilet'
      ),
      fetchAllPages<CategoryRow>(
        (from, to) =>
          supabase
            .from('categories')
            .select('*')
            .eq('user_id', userId)
            .order('kind', { ascending: true })
            .order('key', { ascending: true })
            .range(from, to),
        'Eksport kategorier feilet'
      )
    ]);

    return {
      sessions: sessData.map(rowToSession),
      injuries: injData.map(rowToInjury),
      dailyEntries: dailyData.map(rowToDaily),
      categories: catData.map(rowToCategory)
    };
  }

  private subscribeRealtime(): void {
    this.realtimeChannel = supabase
      .channel('belast-v2-sync')
      .on('postgres_changes', { event: '*', schema: 'belast', table: 'sessions' }, () => void this.sync())
      .on('postgres_changes', { event: '*', schema: 'belast', table: 'injuries' }, () => void this.sync())
      .on('postgres_changes', { event: '*', schema: 'belast', table: 'daily_entries' }, () => void this.sync())
      .on('postgres_changes', { event: '*', schema: 'belast', table: 'categories' }, () => void this.sync())
      .subscribe();
  }
}

export const syncManager = new SyncManager();
export type { SessionEntry, InjuryEntry, DailyEntry };
