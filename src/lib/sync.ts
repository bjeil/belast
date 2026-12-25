import { supabase } from './supabase';
import { getUserId } from './auth';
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
 * Eksisterende v1-tabeller (day_entries) røres aldri.
 */

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline';

export interface SyncState {
  status: SyncStatus;
  lastSyncAt: string | null;
  lastError: string | null;
  pendingPush: number;
}

type Listener = (state: SyncState) => void;

const LAST_SYNC_KEY = 'sync:lastSyncAt';
const SYNC_TIMEOUT_MS = 20_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} tidsavbrutt etter ${ms / 1000} s`)), ms)
    )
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

class SyncManager {
  private state: SyncState = { status: 'idle', lastSyncAt: null, lastError: null, pendingPush: 0 };
  private listeners = new Set<Listener>();
  private syncing = false;
  private realtimeChannel: ReturnType<typeof supabase.channel> | null = null;
  private onlineHandler = () => void this.sync();

  async init(): Promise<void> {
    this.state.lastSyncAt = await kvGet<string | null>(LAST_SYNC_KEY, null);
    this.state.pendingPush = await this.countPending();
    window.addEventListener('online', this.onlineHandler);
    this.subscribeRealtime();
  }

  destroy(): void {
    window.removeEventListener('online', this.onlineHandler);
    if (this.realtimeChannel) {
      supabase.removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }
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

  async runMigrations(): Promise<void> {
    // Datamigrering utføres på serversiden i Supabase (006_migrate_day_entries_to_v2.sql).
  }

  async sync(): Promise<void> {
    if (this.syncing) return;
    const userId = await getUserId();
    if (!userId) return;
    if (!navigator.onLine) {
      this.setState({ status: 'offline' });
      return;
    }
    this.syncing = true;
    this.setState({ status: 'syncing', lastError: null });
    const softErrors: string[] = [];
    try {
      await withTimeout(
        (async () => {
          await this.pushSessions(userId);
          await this.pushInjuries(userId);
          await this.pushDailyEntries(userId);
          await this.pullSessions(userId);
          await this.pullInjuries(userId);
          await this.pullDailyEntries(userId);
          try {
            await this.pushCategories(userId);
            await this.pullCategories(userId);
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
        pendingPush: await this.countPending()
      });
    } catch (e) {
      this.setState({
        status: 'error',
        lastError: e instanceof Error ? friendlySyncError('Synk', e.message) : 'Ukjent synkfeil',
        pendingPush: await this.countPending()
      });
    } finally {
      this.syncing = false;
    }
  }

  private async pushSessions(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'session');
    for (const meta of dirty) {
      if (meta.deleted) {
        // Gyldig rpe=1 plassholder for å tilfredsstille CHECK (rpe between 1 and 10)
        const { error } = await supabase.from('sessions').upsert(
          {
            id: meta.entityId,
            user_id: userId,
            date: '1970-01-01',
            activity: '',
            rpe: 1,
            duration_min: null,
            note: null,
            updated_at: new Date().toISOString(),
            deleted: true
          },
          { onConflict: 'id' }
        );
        if (error) throw new Error(`Push slett økt feilet: ${error.message}`);
        await markSynced('session', meta.entityId, true);
        continue;
      }
      const session = await db.sessions.get(meta.entityId);
      if (!session) {
        await markSynced('session', meta.entityId, true);
        continue;
      }
      const { error } = await supabase
        .from('sessions')
        .upsert(sessionToRow(session, userId), { onConflict: 'id' });
      if (error) throw new Error(`Push økt feilet (${session.date}): ${error.message}`);
      await markSynced('session', meta.entityId, false);
    }
  }

  private async pushInjuries(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'injury');
    for (const meta of dirty) {
      if (meta.deleted) {
        // Gyldig pain=1 plassholder for å tilfredsstille CHECK (pain between 1 and 10)
        const { error } = await supabase.from('injuries').upsert(
          {
            id: meta.entityId,
            user_id: userId,
            date: '1970-01-01',
            body_part: '',
            pain: 1,
            note: null,
            updated_at: new Date().toISOString(),
            deleted: true
          },
          { onConflict: 'id' }
        );
        if (error) throw new Error(`Push slett skade feilet: ${error.message}`);
        await markSynced('injury', meta.entityId, true);
        continue;
      }
      const injury = await db.injuries.get(meta.entityId);
      if (!injury) {
        await markSynced('injury', meta.entityId, true);
        continue;
      }
      const { error } = await supabase
        .from('injuries')
        .upsert(injuryToRow(injury, userId), { onConflict: 'id' });
      if (error) throw new Error(`Push skade feilet (${injury.date}): ${error.message}`);
      await markSynced('injury', meta.entityId, false);
    }
  }

  private async pushDailyEntries(userId: string): Promise<void> {
    const dirty = (await getDirtySyncMeta()).filter((m) => m.entityType === 'daily');
    for (const meta of dirty) {
      if (meta.deleted) {
        const { error } = await supabase.from('daily_entries').upsert(
          {
            user_id: userId,
            date: meta.entityId,
            sleep_score: null,
            sleep_hours: null,
            nutrition_score: null,
            rest_day: false,
            note: null,
            updated_at: new Date().toISOString(),
            deleted: true
          },
          { onConflict: 'user_id,date' }
        );
        if (error) throw new Error(`Push slett dag feilet (${meta.entityId}): ${error.message}`);
        await markSynced('daily', meta.entityId, true);
        continue;
      }
      const entry = await db.dailyEntries.get(meta.entityId);
      if (!entry) {
        await markSynced('daily', meta.entityId, true);
        continue;
      }
      const { error } = await supabase
        .from('daily_entries')
        .upsert(dailyToRow(entry, userId), { onConflict: 'user_id,date' });
      if (error) throw new Error(`Push dag feilet (${entry.date}): ${error.message}`);
      await markSynced('daily', meta.entityId, false);
    }
  }

  private async pullSessions(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('sessions')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: true });
    if (error) throw new Error(`Pull økter feilet: ${error.message}`);
    if (!data) return;

    for (const raw of data as SessionRow[]) {
      const cloud = rowToSession(raw);
      const meta = await getSyncMeta('session', raw.id);
      const local = await db.sessions.get(raw.id);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) await hardDeleteEntity('session', raw.id);
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.sessions.put(cloud);
        await markSynced('session', raw.id, false);
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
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
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.sessions.put(cloud);
        await markSynced('session', raw.id, false);
      }
    }
  }

  private async pullInjuries(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('injuries')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: true });
    if (error) throw new Error(`Pull skader feilet: ${error.message}`);
    if (!data) return;

    for (const raw of data as InjuryRow[]) {
      const cloud = rowToInjury(raw);
      const meta = await getSyncMeta('injury', raw.id);
      const local = await db.injuries.get(raw.id);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) await hardDeleteEntity('injury', raw.id);
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.injuries.put(cloud);
        await markSynced('injury', raw.id, false);
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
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
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.injuries.put(cloud);
        await markSynced('injury', raw.id, false);
      }
    }
  }

  private async pullDailyEntries(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('daily_entries')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: true });
    if (error) throw new Error(`Pull dagsregistreringer feilet: ${error.message}`);
    if (!data) return;

    for (const raw of data as DailyEntryRow[]) {
      const cloud = rowToDaily(raw);
      const meta = await getSyncMeta('daily', raw.date);
      const local = await db.dailyEntries.get(raw.date);

      if (raw.deleted) {
        if (local && meta?.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
        if (local) await hardDeleteEntity('daily', raw.date);
        continue;
      }
      if (!local) {
        if (meta?.deleted && meta.dirty) continue;
        await db.dailyEntries.put(cloud);
        await markSynced('daily', raw.date, false);
        continue;
      }
      if (meta?.dirty) {
        if (new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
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
        }
        continue;
      }
      if (new Date(raw.updated_at) > new Date(local.updatedAt)) {
        await db.dailyEntries.put(cloud);
        await markSynced('daily', raw.date, false);
      }
    }
  }

  private async pushCategories(userId: string): Promise<void> {
    const dirty = await getDirtyCategories();
    const errors: string[] = [];
    for (const cat of dirty) {
      const row = categoryToRow(cat, userId);
      const { error } = await supabase
        .from('categories')
        .upsert(row, { onConflict: 'user_id,kind,key' });
      if (error) {
        errors.push(`kategori ${cat.kind}/${cat.key}: ${error.message}`);
        continue;
      }
      await markCategorySynced(cat.kind, cat.key);
    }
    if (errors.length > 0) {
      throw new Error(`Push kategorier feilet (${errors.length}/${dirty.length}): ${errors[0]}`);
    }
  }

  private async pullCategories(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('categories')
      .select('*')
      .eq('user_id', userId);
    if (error) throw new Error(`Pull kategorier feilet: ${error.message}`);
    if (!data) return;

    for (const raw of data as CategoryRow[]) {
      const cloudCat = rowToCategory(raw);
      const local = await getCategoryRow(raw.kind, raw.key);
      if (!local) {
        await saveCategoryRowFromCloud(cloudCat);
        continue;
      }
      if (local.dirty && new Date(local.updatedAt) > new Date(raw.updated_at)) continue;
      if (new Date(raw.updated_at) >= new Date(local.updatedAt) && !sameCategoryContent(local, cloudCat)) {
        await saveCategoryRowFromCloud(cloudCat);
      }
    }
  }

  async fullDownload(): Promise<{ imported: number; skipped: number }> {
    const userId = await getUserId();
    if (!userId) throw new Error('Ikke logget inn');
    let imported = 0;
    let skipped = 0;

    const [{ data: sessData, error: sErr }, { data: injData, error: iErr }, { data: dailyData, error: dErr }] =
      await Promise.all([
        supabase.from('sessions').select('*').eq('user_id', userId),
        supabase.from('injuries').select('*').eq('user_id', userId),
        supabase.from('daily_entries').select('*').eq('user_id', userId)
      ]);
    if (sErr) throw new Error(`Nedlasting økter feilet: ${sErr.message}`);
    if (iErr) throw new Error(`Nedlasting skader feilet: ${iErr.message}`);
    if (dErr) throw new Error(`Nedlasting dagsregistreringer feilet: ${dErr.message}`);

    for (const raw of (sessData ?? []) as SessionRow[]) {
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
    for (const raw of (injData ?? []) as InjuryRow[]) {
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
    for (const raw of (dailyData ?? []) as DailyEntryRow[]) {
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
    this.setState({ pendingPush: await this.countPending() });
    return { imported, skipped };
  }

  /** Sletter KUN v2-tabeller (+ historikk og kategorier). day_entries-arkivet røres ALDRI. */
  async deleteAllCloudData(): Promise<void> {
    const { error } = await supabase.rpc('delete_all_my_v2_data');
    if (error) throw new Error(`Sletting i sky feilet: ${error.message}`);
  }

  async exportCloudData(): Promise<V2Data & { categories: Category[] }> {
    const userId = await getUserId();
    if (!userId) throw new Error('Ikke logget inn');
    const [sessRes, injRes, dailyRes, catRes] = await Promise.all([
      supabase.from('sessions').select('*').eq('user_id', userId).eq('deleted', false).order('date', { ascending: true }),
      supabase.from('injuries').select('*').eq('user_id', userId).eq('deleted', false).order('date', { ascending: true }),
      supabase.from('daily_entries').select('*').eq('user_id', userId).eq('deleted', false).order('date', { ascending: true }),
      supabase.from('categories').select('*').eq('user_id', userId)
    ]);
    if (sessRes.error) throw new Error(`Eksport økter feilet: ${sessRes.error.message}`);
    if (injRes.error) throw new Error(`Eksport skader feilet: ${injRes.error.message}`);
    if (dailyRes.error) throw new Error(`Eksport dagsregistreringer feilet: ${dailyRes.error.message}`);
    if (catRes.error) throw new Error(`Eksport kategorier feilet: ${catRes.error.message}`);

    return {
      sessions: ((sessRes.data ?? []) as SessionRow[]).map(rowToSession),
      injuries: ((injRes.data ?? []) as InjuryRow[]).map(rowToInjury),
      dailyEntries: ((dailyRes.data ?? []) as DailyEntryRow[]).map(rowToDaily),
      categories: ((catRes.data ?? []) as CategoryRow[]).map(rowToCategory)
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
