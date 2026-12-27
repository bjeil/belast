import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  type CategoryRow
} from '../src/lib/supabaseTypes';
import type { Category, DailyEntry, InjuryEntry, SessionEntry } from '../src/lib/types';
import { clearAllV2Data, db, deleteSession, getConflicts, saveSession } from '../src/lib/db';
import { clearAllCategories, getAllCategoryRows, getDirtyCategories, seedDefaultCategories } from '../src/lib/categories';

const USER_ID = 'test-user-uuid';

// In-memory Supabase mock for SyncManager tests
const mockCloud: Record<string, any[]> = {
  sessions: [],
  injuries: [],
  daily_entries: [],
  categories: []
};
const mockUpdates: { table: string; payload: any; filters: Record<string, any> }[] = [];
const mockUpserts: { table: string; rows: any[] }[] = [];

vi.mock('../src/lib/auth', () => ({
  getCachedUserId: vi.fn(async () => USER_ID),
  getUserId: vi.fn(async () => USER_ID)
}));

vi.mock('../src/lib/supabase', () => {
  const makeQuery = (table: string) => {
    const filters: Record<string, any> = {};
    let rangeFrom = 0;
    let rangeTo = Infinity;

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters[col] = val;
        return builder;
      },
      order: () => builder,
      range: (from: number, to: number) => {
        rangeFrom = from;
        rangeTo = to;
        return builder;
      },
      upsert: async (rows: any | any[]) => {
        const list = Array.isArray(rows) ? rows : [rows];
        mockUpserts.push({ table, rows: list });
        for (const row of list) {
          const idx = mockCloud[table].findIndex((r) =>
            table === 'daily_entries'
              ? r.user_id === row.user_id && r.date === row.date
              : table === 'categories'
                ? r.user_id === row.user_id && r.kind === row.kind && r.key === row.key
                : r.id === row.id
          );
          if (idx >= 0) mockCloud[table][idx] = { ...mockCloud[table][idx], ...row };
          else mockCloud[table].push({ ...row });
        }
        return { error: null };
      },
      update: (payload: any) => {
        const updateFilters: Record<string, any> = {};
        const upd: any = {
          eq: (col: string, val: any) => {
            updateFilters[col] = val;
            return upd;
          },
          then: (resolve: any) => {
            mockUpdates.push({ table, payload, filters: { ...updateFilters } });
            for (const row of mockCloud[table]) {
              const match = Object.entries(updateFilters).every(([k, v]) => row[k] === v);
              if (match) Object.assign(row, payload);
            }
            return Promise.resolve({ error: null }).then(resolve);
          }
        };
        return upd;
      },
      then: (resolve: any) => {
        const filtered = (mockCloud[table] ?? []).filter((r) =>
          Object.entries(filters).every(([k, v]) => r[k] === v)
        );
        return Promise.resolve({
          data: filtered.slice(rangeFrom, rangeTo + 1),
          error: null
        }).then(resolve);
      }
    };
    return builder;
  };

  return {
    supabase: {
      from: (table: string) => makeQuery(table),
      rpc: vi.fn(async () => ({ error: null })),
      channel: () => ({ on: function () { return this; }, subscribe: () => ({}) }),
      removeChannel: vi.fn()
    },
    usernameToEmail: (u: string) => `${u.trim().toLowerCase()}@belast.app`
  };
});

import { fetchAllPages, syncManager } from '../src/lib/sync';

describe('sessionToRow / rowToSession', () => {
  const s: SessionEntry = {
    id: 'sess-1',
    date: '2026-12-20',
    activity: 'trening_hana',
    rpe: 7,
    durationMin: 90,
    note: 'Bra økt',
    updatedAt: '2026-12-20T18:00:00.000Z'
  };

  it('roundtrip uten datatap', () => {
    const row = sessionToRow(s, USER_ID);
    expect(row.user_id).toBe(USER_ID);
    expect(row.deleted).toBe(false);
    expect(rowToSession(row)).toEqual(s);
  });

  it('sameSessionContent sammenligner innhold og ignorerer updatedAt', () => {
    expect(sameSessionContent(s, { ...s, updatedAt: '2026-12-21T00:00:00.000Z' })).toBe(true);
    expect(sameSessionContent(s, { ...s, rpe: 8 })).toBe(false);
    expect(sameSessionContent(s, { ...s, durationMin: 60 })).toBe(false);
  });
});

describe('injuryToRow / rowToInjury', () => {
  const inj: InjuryEntry = {
    id: 'inj-1',
    date: '2026-12-20',
    bodyPart: 'kne',
    pain: 4,
    note: 'Litt ømt',
    updatedAt: '2026-12-20T18:00:00.000Z'
  };

  it('roundtrip uten datatap', () => {
    const row = injuryToRow(inj, USER_ID);
    expect(rowToInjury(row)).toEqual(inj);
    expect(sameInjuryContent(inj, { ...inj, pain: 5 })).toBe(false);
  });
});

describe('dailyToRow / rowToDaily', () => {
  const d: DailyEntry = {
    id: 'daily-1',
    date: '2026-12-26',
    sleepScore: 8,
    sleepHours: 9,
    nutritionScore: 7,
    restDay: false,
    note: 'Fin dag',
    updatedAt: '2026-12-26T20:00:00.000Z'
  };

  it('roundtrip inkl. sleepHours og restDay', () => {
    const row = dailyToRow(d, USER_ID);
    expect(row.sleep_hours).toBe(9);
    expect(row.rest_day).toBe(false);
    expect(rowToDaily(row)).toEqual(d);
    expect(sameDailyContent(d, { ...d, sleepHours: 8 })).toBe(false);
    expect(sameDailyContent(d, { ...d, restDay: true })).toBe(false);
  });

  it('bevarer sleepHours = 0 (null ≠ 0)', () => {
    const zero = { ...d, sleepHours: 0 };
    const row = dailyToRow(zero, USER_ID);
    expect(row.sleep_hours).toBe(0);
    expect(rowToDaily(row).sleepHours).toBe(0);
  });
});

describe('categoryToRow / rowToCategory', () => {
  const cat: Category = {
    kind: 'activity',
    key: 'kamp_akademi',
    label: 'Kamp – akademi',
    sortOrder: 10,
    active: true,
    updatedAt: '2026-01-15T20:00:00.000Z'
  };

  it('roundtrip og innholdssammenligning', () => {
    const row = categoryToRow(cat, USER_ID);
    const fullRow: CategoryRow = { id: 'some-uuid', ...row };
    const back = rowToCategory(fullRow);
    expect(back).toMatchObject({ userId: USER_ID, kind: 'activity', key: 'kamp_akademi', active: true });
    expect(sameCategoryContent(cat, { ...cat, label: 'Annet' })).toBe(false);
  });
});

describe('SyncManager (herdet v2-synk)', () => {
  beforeEach(async () => {
    await db.open();
    await clearAllV2Data();
    await clearAllCategories();
    mockCloud.sessions = [];
    mockCloud.injuries = [];
    mockCloud.daily_entries = [];
    mockCloud.categories = [];
    mockUpdates.length = 0;
    mockUpserts.length = 0;
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  it('seedDefaultCategories overskriver ikke tilpassede kategorier i skyen (#43)', async () => {
    mockCloud.categories = [
      {
        id: 'cat-1',
        user_id: USER_ID,
        kind: 'activity',
        key: 'kamp_akademi',
        label: 'Egendefinert Kamp',
        sort_order: 5,
        active: false,
        updated_at: '2026-12-01T12:00:00.000Z'
      }
    ];

    await seedDefaultCategories();
    expect(await getDirtyCategories()).toHaveLength(0);

    await syncManager.sync();
    const cats = await getAllCategoryRows();
    const kamp = cats.find((c) => c.kind === 'activity' && c.key === 'kamp_akademi');
    expect(kamp?.label).toBe('Egendefinert Kamp');
    expect(kamp?.active).toBe(false);
    expect(mockUpserts.filter((u) => u.table === 'categories')).toHaveLength(0);
  });

  it('pull-før-push lar nyere sky-versjon vinne og logger konflikt (#44)', async () => {
    await saveSession({
      id: 's-conflict',
      date: '2026-12-20',
      activity: 'styrketrening',
      rpe: 4,
      durationMin: 60,
      updatedAt: '2026-12-20T10:00:00.000Z'
    });
    // Sett eldre tidsstempel lokalt direkte for å simulere offline-enhet
    await db.sessions.update('s-conflict', { updatedAt: '2026-12-20T10:00:00.000Z' });

    mockCloud.sessions = [
      {
        id: 's-conflict',
        user_id: USER_ID,
        date: '2026-12-20',
        activity: 'styrketrening',
        rpe: 9,
        duration_min: 60,
        note: null,
        updated_at: '2026-12-20T15:00:00.000Z',
        deleted: false
      }
    ];

    await syncManager.sync();
    const local = await db.sessions.get('s-conflict');
    expect(local?.rpe).toBe(9);
    const conflicts = await getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].resolution).toBe('cloud');
  });

  it('soft-delete oppdaterer deleted=true på stedet uten 1970-01-01-plassholder (#44)', async () => {
    mockCloud.sessions = [
      {
        id: 's-real',
        user_id: USER_ID,
        date: '2026-12-22',
        activity: 'kamp_akademi',
        rpe: 8,
        duration_min: 70,
        note: 'Viktig kamp',
        updated_at: '2026-12-22T18:00:00.000Z',
        deleted: false
      }
    ];
    await deleteSession('s-real');
    await syncManager.sync();

    expect(mockUpdates).toHaveLength(1);
    expect(mockUpdates[0].table).toBe('sessions');
    expect(mockUpdates[0].payload.deleted).toBe(true);
    expect(mockCloud.sessions[0].date).toBe('2026-12-22');
    expect(mockCloud.sessions[0].activity).toBe('kamp_akademi');
  });

  it('offline-modus setter status=offline umiddelbart (#44)', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    await syncManager.sync();
    expect(syncManager.getState().status).toBe('offline');
  });

  it('fetchAllPages paginerer utover 1 000 rader (#44)', async () => {
    const allRows = Array.from({ length: 1250 }, (_, i) => ({ id: i }));
    const fetched = await fetchAllPages<{ id: number }>(
      async (from, to) => ({ data: allRows.slice(from, to + 1), error: null }),
      'Test'
    );
    expect(fetched).toHaveLength(1250);
  });
});
