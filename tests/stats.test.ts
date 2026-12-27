import { describe, expect, it } from 'vitest';
import { addDays, startOfDay } from 'date-fns';
import { currentStreak, longestStreak, toISODate, weekStartISO } from '../src/lib/dates';
import {
  activityRpeSummaries,
  acwrZoneAU,
  computeAUACWR,
  computeMonotonyAndStrain,
  computeReadiness,
  consecutiveHighPainDays,
  dailyStats30Series,
  formatDurationHM,
  hoursTrainedLast7Days,
  injuryTrendsByBodyPart,
  painByBodyPart,
  rpeByActivitySeries,
  sessionLoadAU,
  weightedDayRpe,
  weeklyLoadACWRSeries
} from '../src/lib/stats';
import type { DailyEntry, InjuryEntry, SessionEntry, V2Data } from '../src/lib/types';

const NOW = new Date('2025-06-15T12:00:00'); // søndag
const iso = (offset: number) => toISODate(addDays(startOfDay(NOW), -offset));

function session(date: string, overrides: Partial<SessionEntry> = {}): SessionEntry {
  return {
    id: `s-${date}-${overrides.activity ?? 'trening_akademi'}-${Math.random()}`,
    date,
    activity: 'trening_akademi',
    rpe: 6,
    durationMin: 60,
    updatedAt: `${date}T18:00:00.000Z`,
    ...overrides
  };
}

function injury(date: string, overrides: Partial<InjuryEntry> = {}): InjuryEntry {
  return {
    id: `i-${date}-${Math.random()}`,
    date,
    bodyPart: 'kne',
    pain: 5,
    updatedAt: `${date}T18:00:00.000Z`,
    ...overrides
  };
}

function daily(date: string, overrides: Partial<DailyEntry> = {}): DailyEntry {
  return {
    id: `d-${date}`,
    date,
    restDay: false,
    updatedAt: `${date}T20:00:00.000Z`,
    ...overrides
  };
}

function v2(partial: Partial<V2Data> = {}): V2Data {
  return {
    sessions: partial.sessions ?? [],
    injuries: partial.injuries ?? [],
    dailyEntries: partial.dailyEntries ?? []
  };
}

describe('streaks (ekskluderer i dag med mindre i dag er loggført)', () => {
  it('teller streak fra i dag når i dag er loggført', () => {
    expect(currentStreak([{ date: iso(0) }, { date: iso(1) }, { date: iso(2) }], NOW)).toBe(3);
  });

  it('teller streak fra i går når i dag mangler', () => {
    expect(currentStreak([{ date: iso(1) }, { date: iso(2) }, { date: iso(3) }], NOW)).toBe(3);
  });

  it('returnerer 0 når verken i dag eller i går er loggført', () => {
    expect(currentStreak([{ date: iso(2) }, { date: iso(3) }], NOW)).toBe(0);
  });

  it('beregner lengste streak', () => {
    expect(
      longestStreak([{ date: iso(0) }, { date: iso(1) }, { date: iso(2) }, { date: iso(10) }, { date: iso(11) }])
    ).toBe(3);
  });
});

describe('sessionLoadAU, computeAUACWR & weeklyLoadACWRSeries (per-session sRPE)', () => {
  it('beregner sRPE per økt som rpe × durationMin', () => {
    expect(sessionLoadAU(session(iso(0), { rpe: 7, durationMin: 90 }))).toBe(630);
    expect(sessionLoadAU(session(iso(0), { rpe: 7, durationMin: undefined }))).toBe(0);
    expect(sessionLoadAU(session(iso(0), { rpe: 7, durationMin: 0 }))).toBe(0);
  });

  it('summerer flere økter samme dag i ACWR', () => {
    const sessions = [
      // Akutt: to økter på dag 0 = 600 + 300 = 900 AU, + 1 økt dag 2 = 300 AU -> 1200 AU
      session(iso(0), { activity: 'trening_hana', rpe: 10, durationMin: 60 }),
      session(iso(0), { activity: 'gym', rpe: 5, durationMin: 60 }),
      session(iso(2), { activity: 'egentrening', rpe: 5, durationMin: 60 }),
      // Kronisk: 4 uker × 800 AU
      ...[8, 15, 22, 29].map((off) => session(iso(off), { rpe: 8, durationMin: 100 }))
    ];
    const res = computeAUACWR(sessions, NOW);
    expect(res.acute).toBe(1200);
    expect(res.chronic).toBe(800);
    expect(res.ratio).toBeCloseTo(1.5);
    expect(res.zone).toBe('danger');
  });

  it('acwrZoneAU følger terskler', () => {
    expect(acwrZoneAU(null)).toBe('unknown');
    expect(acwrZoneAU(0.79)).toBe('low');
    expect(acwrZoneAU(0.8)).toBe('sweet');
    expect(acwrZoneAU(1.3)).toBe('sweet');
    expect(acwrZoneAU(1.31)).toBe('high');
    expect(acwrZoneAU(1.49)).toBe('high');
    expect(acwrZoneAU(1.5)).toBe('danger');
  });

  it('weeklyLoadACWRSeries returnerer antall uker med bånd og øktantall', () => {
    const sessions: SessionEntry[] = [];
    for (let w = 0; w < 6; w++) {
      sessions.push(session(iso(w * 7), { rpe: 8, durationMin: 90 }));
      sessions.push(session(iso(w * 7), { activity: 'gym', rpe: 4, durationMin: 70 }));
    }
    const series = weeklyLoadACWRSeries(sessions, 4, NOW);
    expect(series).toHaveLength(4);
    const last = series[series.length - 1];
    expect(last.weeklyLoadAU).toBe(1000);
    expect(last.chronicLoadAU).toBe(1000);
    expect(last.sessions).toBe(2);
    expect(last.activeDays).toBe(1);
    expect(last.zone).toBe('sweet');
  });
});

describe('computeReadiness (Goldilocks v2)', () => {
  it('gir Nivå 1 / Tren som normalt når alt er grønt', () => {
    const data = v2({
      sessions: [0, 7, 14, 21, 28].map((off) => session(iso(off), { rpe: 6, durationMin: 60 })),
      dailyEntries: [daily(iso(0), { sleepScore: 8, nutritionScore: 8 })]
    });
    const r = computeReadiness(data, NOW);
    expect(r.level).toBe(1);
    expect(r.call).toBe('normal');
    expect(r.sleep.status).toBe('green');
    expect(r.nutrition.status).toBe('green');
    expect(r.pain.status).toBe('green');
    expect(r.acwr.status).toBe('green');
  });

  it('bytter til Nivå 2 ved smerte i injuries', () => {
    const mod = computeReadiness(
      v2({
        injuries: [injury(iso(0), { pain: 4 })],
        dailyEntries: [daily(iso(0), { sleepScore: 8, nutritionScore: 8 })]
      }),
      NOW
    );
    expect(mod.level).toBe(2);
    expect(mod.call).toBe('modify');

    const red = computeReadiness(
      v2({
        injuries: [injury(iso(0), { pain: 7 })],
        dailyEntries: [daily(iso(0), { sleepScore: 8, nutritionScore: 8 })]
      }),
      NOW
    );
    expect(red.level).toBe(2);
    expect(red.call).toBe('recover');
    expect(red.pain.status).toBe('red');
  });

  it('bytter til Nivå 2 ved lav søvn eller næring', () => {
    const r = computeReadiness(
      v2({ dailyEntries: [daily(iso(0), { sleepScore: 4, nutritionScore: 8 })] }),
      NOW
    );
    expect(r.level).toBe(2);
    expect(r.call).toBe('modify');
    expect(r.sleep.status).toBe('red');
  });

  it('gir Nivå 1 / Rom for å øke ved lav ACWR og grønn beredskap', () => {
    const data = v2({
      sessions: [
        session(iso(0), { rpe: 3, durationMin: 30 }),
        ...[8, 15, 22, 29].map((off) => session(iso(off), { rpe: 8, durationMin: 90 }))
      ],
      dailyEntries: [daily(iso(0), { sleepScore: 8, nutritionScore: 8 })]
    });
    const r = computeReadiness(data, NOW);
    expect(r.level).toBe(1);
    expect(r.call).toBe('push');
    expect(r.acwr.zone).toBe('low');
  });

  it('bruker de 7 foregående dagene før i dag når søvn/næring ikke er ført i dag', () => {
    const data = v2({
      dailyEntries: [
        ...[1, 2, 3, 4, 5, 6, 7].map((off) =>
          daily(iso(off), { sleepScore: 8, nutritionScore: 7 })
        ),
        daily(iso(8), { sleepScore: 1, nutritionScore: 1 }) // utenfor 7-dagersvinduet
      ]
    });
    const r = computeReadiness(data, NOW);
    expect(r.sleep.count).toBe(7);
    expect(r.sleep.avg7d).toBeCloseTo(8);
    expect(r.sleep.detail).toBe('7 dgr siste 7 d');
    expect(r.nutrition.count).toBe(7);
    expect(r.nutrition.avg7d).toBeCloseTo(7);
    expect(r.nutrition.detail).toBe('7 dgr siste 7 d');
  });

  it('inkluderer i dag og dropper dag 7 når søvn/næring er ført i dag', () => {
    const data = v2({
      dailyEntries: [
        daily(iso(0), { sleepScore: 9, nutritionScore: 10 }),
        ...[1, 2, 3, 4, 5, 6].map((off) =>
          daily(iso(off), { sleepScore: 9, nutritionScore: 10 })
        ),
        daily(iso(7), { sleepScore: 2, nutritionScore: 2 }) // skal ekskluderes
      ]
    });
    const r = computeReadiness(data, NOW);
    expect(r.sleep.count).toBe(7);
    expect(r.sleep.avg7d).toBeCloseTo(9);
    expect(r.nutrition.count).toBe(7);
    expect(r.nutrition.avg7d).toBeCloseTo(10);
  });

  it('skifter vindu per verdi ved delvis logging i dag', () => {
    const data = v2({
      sessions: [session(iso(0), { rpe: 6, durationMin: 60 })],
      dailyEntries: [
        daily(iso(0), { sleepScore: 10 }), // kun søvn ført i dag, ikke næring
        ...[1, 2, 3, 4, 5, 6].map((off) =>
          daily(iso(off), { sleepScore: 10, nutritionScore: 8 })
        ),
        daily(iso(7), { sleepScore: 3, nutritionScore: 8 })
      ]
    });
    const r = computeReadiness(data, NOW);
    // Søvn bruker dag 0..6 (ekskluderer dag 7 med score 3)
    expect(r.sleep.count).toBe(7);
    expect(r.sleep.avg7d).toBeCloseTo(10);
    // Næring bruker dag 1..7 (inkluderer dag 7 med score 8)
    expect(r.nutrition.count).toBe(7);
    expect(r.nutrition.avg7d).toBeCloseTo(8);
  });
});

describe('hoursTrainedLast7Days, rpeByActivitySeries, painByBodyPart & dailyStats30Series', () => {
  it('ekskluderer i dag når i dag ikke har data', () => {
    const data = v2({
      sessions: [
        session(iso(1), { durationMin: 60 }),
        session(iso(7), { durationMin: 90 }),
        session(iso(8), { durationMin: 120 })
      ]
    });
    const r = hoursTrainedLast7Days(data, NOW);
    expect(r.includesToday).toBe(false);
    expect(r.minutes).toBe(150);
    expect(r.hours).toBeCloseTo(2.5);
  });

  it('inkluderer i dag når i dag har data og summerer flere økter', () => {
    const data = v2({
      sessions: [
        session(iso(0), { durationMin: 60 }),
        session(iso(0), { activity: 'gym', durationMin: 30 }),
        session(iso(6), { durationMin: 60 }),
        session(iso(7), { durationMin: 90 })
      ]
    });
    const r = hoursTrainedLast7Days(data, NOW);
    expect(r.includesToday).toBe(true);
    expect(r.minutes).toBe(150);
  });

  it('rpeByActivitySeries plotter individuelle økter og filtrerer på økttype', () => {
    const sessions = [
      session(iso(2), { id: 'a', activity: 'trening_hana', rpe: 7, durationMin: 90 }),
      session(iso(2), { id: 'b', activity: 'gym', rpe: 3, durationMin: 60 }),
      session(iso(1), { id: 'c', activity: 'trening_hana', rpe: 8, durationMin: 90 })
    ];
    expect(rpeByActivitySeries(sessions, 'all', 30, NOW)).toHaveLength(3);
    const trening = rpeByActivitySeries(sessions, 'trening_hana', 30, NOW);
    expect(trening.map((p) => p.rpe)).toEqual([7, 8]);
  });

  it('activityRpeSummaries summerer per økttype', () => {
    const sessions = [
      session(iso(3), { activity: 'trening_hana', rpe: 6, durationMin: 90 }),
      session(iso(1), { activity: 'trening_hana', rpe: 8, durationMin: 90 }),
      session(iso(2), { activity: 'gym', rpe: 4, durationMin: 60 })
    ];
    const sum = activityRpeSummaries(sessions, 90, NOW);
    expect(sum[0]).toMatchObject({
      key: 'trening_hana',
      count: 2,
      avgRpe: 7,
      maxRpe: 8,
      avgDurationMin: 90,
      totalLoadAU: 1260
    });
  });

  it('consecutiveHighPainDays og painByBodyPart leser fra injuries', () => {
    const injuries = [
      injury(iso(0), { bodyPart: 'kne', pain: 7 }),
      injury(iso(1), { bodyPart: 'kne', pain: 6 }),
      injury(iso(2), { bodyPart: 'fot', pain: 3 })
    ];
    expect(consecutiveHighPainDays(injuries, 6, NOW)).toBe(2);
    const byPart = painByBodyPart(injuries, 30, NOW);
    expect(byPart.kne).toMatchObject({ count: 2, totalLevel: 13, maxLevel: 7 });
    expect(byPart.fot).toMatchObject({ count: 1, totalLevel: 3, maxLevel: 3 });
  });

  it('dailyStats30Series summerer sRPE AU per dag og inkluderer sleepHours', () => {
    const data = v2({
      sessions: [
        session(iso(0), { rpe: 7, durationMin: 90 }),
        session(iso(0), { activity: 'gym', rpe: 4, durationMin: 60 })
      ],
      dailyEntries: [daily(iso(0), { sleepScore: 8, sleepHours: 8, nutritionScore: 7 })]
    });
    const s = dailyStats30Series(data, 30, NOW);
    expect(s).toHaveLength(30);
    expect(s[29]).toMatchObject({
      date: iso(0),
      loadAU: 870,
      weightedRpe: 5.8, // 870 / 150
      sessionCount: 2,
      durationMin: 150,
      sleepScore: 8,
      sleepHours: 8,
      nutritionScore: 7
    });
  });

  it('weightedDayRpe vekter på varighet og formatDurationHM formaterer timer og minutter', () => {
    expect(weightedDayRpe([])).toBeNull();
    expect(weightedDayRpe([session(iso(0), { rpe: 7, durationMin: 90 })])).toBe(7);
    expect(
      weightedDayRpe([
        session(iso(0), { rpe: 8, durationMin: 90 }),
        session(iso(0), { activity: 'gym', rpe: 4, durationMin: 30 })
      ])
    ).toBe(7); // (720 + 120) / 120 = 7.0
    // Fallback til uvektet snitt når ingen økt har varighet > 0
    expect(
      weightedDayRpe([
        session(iso(0), { rpe: 4, durationMin: undefined }),
        session(iso(0), { activity: 'gym', rpe: 6, durationMin: 0 })
      ])
    ).toBe(5);

    expect(formatDurationHM(null)).toBe('');
    expect(formatDurationHM(45)).toBe('45 min');
    expect(formatDurationHM(60)).toBe('1 t');
    expect(formatDurationHM(90)).toBe('1 t 30 min');
    expect(formatDurationHM(120)).toBe('2 t');
  });

  it('weekStartISO følger norsk uke (mandag–søndag)', () => {
    expect(weekStartISO('2025-06-15')).toBe('2025-06-09');
    expect(weekStartISO('2025-06-16')).toBe('2025-06-16');
  });

  it('ACWR krever minst 21 dagers historikk og ekskluderer tom dag i dag', () => {
    const shortHistory = [
      session(iso(1), { rpe: 8, durationMin: 90 }),
      session(iso(10), { rpe: 6, durationMin: 60 })
    ];
    const shortRes = computeAUACWR(shortHistory, NOW);
    expect(shortRes.insufficientHistory).toBe(true);
    expect(shortRes.ratio).toBeNull();
    expect(shortRes.zone).toBe('unknown');

    const withTodayEmpty = [
      session(iso(1), { rpe: 6, durationMin: 60 }),
      ...[8, 15, 22, 29].map((off) => session(iso(off), { rpe: 6, durationMin: 60 }))
    ];
    const morning = computeAUACWR(withTodayEmpty, NOW);
    expect(morning.insufficientHistory).toBe(false);
    expect(morning.acute).toBe(360);
    expect(morning.chronic).toBe(360);
    expect(morning.ratio).toBeCloseTo(1.0);
  });

  it('computeReadiness inkluderer søvnlengde (sleepHours) i søvnstatus', () => {
    const lowHours = computeReadiness(
      v2({
        dailyEntries: [daily(iso(0), { sleepScore: 8, sleepHours: 5, nutritionScore: 8 })]
      }),
      NOW
    );
    expect(lowHours.sleep.status).toBe('red');
    expect(lowHours.sleep.avgHours7d).toBe(5);
    expect(lowHours.level).toBe(2);
    expect(lowHours.reasons.some((r) => r.includes('Lite søvn'))).toBe(true);

    const goodHours = computeReadiness(
      v2({
        dailyEntries: [daily(iso(0), { sleepScore: 8, sleepHours: 9, nutritionScore: 8 })]
      }),
      NOW
    );
    expect(goodHours.sleep.status).toBe('green');
    expect(goodHours.sleep.detail).toContain('9.0 t');
  });

  it('computeMonotonyAndStrain og injuryTrendsByBodyPart fungerer riktig', () => {
    const variedSessions = [
      session(iso(1), { rpe: 9, durationMin: 90 }),
      session(iso(3), { rpe: 6, durationMin: 60 }),
      session(iso(5), { rpe: 4, durationMin: 45 })
    ];
    const ms = computeMonotonyAndStrain(variedSessions, NOW);
    expect(ms.weeklyLoadAU).toBe(810 + 360 + 180);
    expect(ms.monotony).not.toBeNull();
    expect(ms.strain).not.toBeNull();
    expect(ms.level).toBe('low');

    const trends = injuryTrendsByBodyPart(
      [
        injury(iso(5), { bodyPart: 'kne', pain: 3 }),
        injury(iso(2), { bodyPart: 'kne', pain: 6 }),
        injury(iso(1), { bodyPart: 'fot', pain: 4 })
      ],
      30,
      NOW
    );
    expect(trends[0].bodyPart).toBe('fot');
    expect(trends[1]).toMatchObject({ bodyPart: 'kne', trend: 'up', latestPain: 6, maxPain: 6, count: 2 });
  });
});
