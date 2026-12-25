import { describe, expect, it } from 'vitest';
import {
  categoryToRow,
  dailyToRow,
  deepEqual,
  injuryToRow,
  parsePains,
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

const USER_ID = 'test-user-uuid';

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

describe('deepEqual & parsePains', () => {
  it('tåler ulik nøkkelrekkefølge', () => {
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
  });

  it('parsePains filtrerer ugyldige elementer', () => {
    expect(parsePains([{ bodyPart: 'kne', level: 4 }, { level: 3 }, null])).toEqual([
      { bodyPart: 'kne', level: 4 }
    ]);
  });
});
