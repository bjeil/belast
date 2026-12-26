import { describe, expect, it } from 'vitest';
import { addDays, startOfDay } from 'date-fns';
import { toISODate } from '../src/lib/dates';
import { logTableRows, logTableRowsForRange } from '../src/lib/stats';
import type { V2Data } from '../src/lib/types';

const NOW = new Date('2025-06-15T12:00:00'); // søndag
const iso = (offset: number) => toISODate(addDays(startOfDay(NOW), -offset));

describe('logTableRows (v2)', () => {
  it('bruker 90 dager som standard, nyeste først', () => {
    const rows = logTableRows({ sessions: [], injuries: [], dailyEntries: [] }, undefined, NOW);
    expect(rows).toHaveLength(90);
    expect(rows[0].date).toBe(iso(0));
    expect(rows[89].date).toBe(iso(89));
  });

  it('mapper ukedag riktig (mandag–søndag)', () => {
    const rows = logTableRows({ sessions: [], injuries: [], dailyEntries: [] }, 30, NOW);
    expect(rows[0].weekday).toBe('søn');
    expect(rows[6].weekday).toBe('man');
    expect(rows[6].date).toBe('2025-06-09');
  });

  it('summerer økter (sRPE AU, varighet, snitt RPE), skader og søvntimer', () => {
    const data: V2Data = {
      sessions: [
        { id: '1', date: iso(0), activity: 'trening_hana', rpe: 8, durationMin: 90, updatedAt: '2025-06-15T18:00:00Z' },
        { id: '2', date: iso(0), activity: 'gym', rpe: 4, durationMin: 60, updatedAt: '2025-06-15T19:00:00Z' }
      ],
      injuries: [
        { id: 'i1', date: iso(0), bodyPart: 'kne', pain: 4, updatedAt: '2025-06-15T19:00:00Z' },
        { id: 'i2', date: iso(0), bodyPart: 'fot', pain: 3, updatedAt: '2025-06-15T19:00:00Z' }
      ],
      dailyEntries: [
        {
          id: 'd1',
          date: iso(0),
          sleepScore: 8,
          sleepHours: 9,
          nutritionScore: 7,
          restDay: false,
          updatedAt: '2025-06-15T20:00:00Z'
        }
      ]
    };
    const rows = logTableRows(data, 30, NOW);
    expect(rows[0]).toMatchObject({
      date: iso(0),
      weekday: 'søn',
      durationHours: 2.5,
      loadAU: 960, // 720 + 240
      weightedRpe: 6.4, // 960 / 150
      avgRpe: 6,
      sessionCount: 2,
      restDay: false,
      pain: 7,
      hasPain: true,
      sleepScore: 8,
      sleepHours: 9,
      nutritionScore: 7,
      status: 'complete',
      logged: true
    });
  });

  it('markerer hviledag riktig når ingen økter finnes', () => {
    const data: V2Data = {
      sessions: [],
      injuries: [],
      dailyEntries: [
        { id: 'd1', date: iso(1), sleepScore: 8, nutritionScore: 8, restDay: true, updatedAt: '2025-06-14T20:00:00Z' }
      ]
    };
    const rows = logTableRows(data, 30, NOW);
    expect(rows[1]).toMatchObject({
      restDay: true,
      loadAU: null,
      durationHours: null,
      status: 'complete',
      logged: true
    });
  });
});

describe('logTableRowsForRange', () => {
  it('returnerer inkluderende datointervall nyeste først og tomt ved ugyldig intervall', () => {
    const data: V2Data = {
      sessions: [
        { id: '1', date: '2025-06-10', activity: 'trening_hana', rpe: 6, durationMin: 60, updatedAt: '2025-06-10T18:00:00Z' }
      ],
      injuries: [],
      dailyEntries: []
    };
    const rows = logTableRowsForRange(data, { from: '2025-06-10', to: '2025-06-15' }, NOW);
    expect(rows).toHaveLength(6);
    expect(rows[0].date).toBe('2025-06-15');
    expect(rows[5].date).toBe('2025-06-10');
    expect(rows[5].durationHours).toBe(1);

    expect(logTableRowsForRange(data, { from: '2025-06-16', to: '2025-06-10' }, NOW)).toEqual([]);
    expect(
      logTableRowsForRange({ sessions: [], injuries: [], dailyEntries: [] }, {}, NOW)
    ).toEqual([]);
  });
});
