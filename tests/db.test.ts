import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllV2Data,
  db,
  deleteSession,
  getAllDailyEntries,
  getAllInjuries,
  getAllSessions,
  getDirtySyncMeta,
  getSettings,
  importBackupBulk,
  saveDailyEntry,
  saveSession,
  saveSettings,
  setRestDay
} from '../src/lib/db';

describe('db (IndexedDB v2)', () => {
  beforeEach(async () => {
    await db.open();
    await clearAllV2Data();
    await db.kv.clear();
  });

  it('saveSession fjerner hviledag i samme transaksjon og setter dirty syncMeta', async () => {
    expect(await setRestDay('2026-12-26', true)).toBe(true);
    let daily = (await getAllDailyEntries())[0];
    expect(daily.restDay).toBe(true);

    await saveSession({
      id: 's1',
      date: '2026-12-26',
      activity: 'kamp_akademi',
      rpe: 8,
      durationMin: 70,
      updatedAt: '2026-12-26T12:00:00.000Z'
    });

    daily = (await getAllDailyEntries())[0];
    expect(daily.restDay).toBe(false);
    expect(await setRestDay('2026-12-26', true)).toBe(false);

    const dirty = await getDirtySyncMeta();
    expect(dirty.some((m) => m.key === 'session:s1' && !m.deleted)).toBe(true);
    expect(dirty.some((m) => m.key === 'daily:2026-12-26' && !m.deleted)).toBe(true);
  });

  it('deleteSession setter tombstone i syncMeta', async () => {
    await saveSession({
      id: 's-del',
      date: '2026-12-25',
      activity: 'styrketrening',
      rpe: 6,
      durationMin: 60,
      updatedAt: '2026-12-25T12:00:00.000Z'
    });
    await deleteSession('s-del');
    expect(await getAllSessions()).toHaveLength(0);
    const dirty = await getDirtySyncMeta();
    expect(dirty.find((m) => m.key === 'session:s-del')).toMatchObject({
      dirty: true,
      deleted: true
    });
  });

  it('importBackupBulk bevarer updatedAt og håndterer restDay-regel atomisk', async () => {
    await importBackupBulk({
      sessions: [
        {
          id: 'imp-s1',
          date: '2026-12-20',
          activity: 'trening_akademi',
          rpe: 7,
          durationMin: 90,
          updatedAt: '2026-12-20T18:00:00.000Z'
        }
      ],
      injuries: [
        {
          id: 'imp-i1',
          date: '2026-12-20',
          bodyPart: 'kne',
          pain: 3,
          updatedAt: '2026-12-20T19:00:00.000Z'
        }
      ],
      dailyEntries: [
        {
          id: 'imp-d1',
          date: '2026-12-20',
          sleepScore: 8,
          sleepHours: 8,
          nutritionScore: 7,
          restDay: true, // skal overstyres til false fordi det finnes økt
          updatedAt: '2026-12-20T20:00:00.000Z'
        }
      ]
    });

    const [s] = await getAllSessions();
    const [inj] = await getAllInjuries();
    const [d] = await getAllDailyEntries();
    expect(s.updatedAt).toBe('2026-12-20T18:00:00.000Z');
    expect(inj.updatedAt).toBe('2026-12-20T19:00:00.000Z');
    expect(d.updatedAt).toBe('2026-12-20T20:00:00.000Z');
    expect(d.restDay).toBe(false);
  });

  it('saveDailyEntry og getSettings lagrer og slår sammen felter', async () => {
    await saveDailyEntry({
      id: 'd1',
      date: '2026-12-24',
      sleepScore: 8,
      sleepHours: 9,
      nutritionScore: 8,
      restDay: true,
      updatedAt: '2026-12-24T20:00:00.000Z'
    });
    expect((await getAllDailyEntries())[0].sleepHours).toBe(9);

    await saveSettings({ theme: 'light', missingDayStartDate: '2026-12-01' });
    expect(await getSettings()).toEqual({
      theme: 'light',
      missingDayStartDate: '2026-12-01'
    });
  });
});
