import { describe, expect, it } from 'vitest';
import type { DayEntry } from '../src/lib/types';
import {
  computeWindowStats,
  computeACWR,
  acwrZone,
  dailyLoadSeries,
  weeklyLoadSeries,
  weeklyTrendSeries,
  heatmapData,
  loadVsPain,
  consecutiveHighPainDays,
  loadChangePercent,
  dayLoadAU,
  acwrZoneAU,
  computeAUACWR,
  weeklyLoadACWRSeries,
  computeReadiness,
  rpeByActivitySeries,
  activityRpeSummaries,
  hoursTrainedLast7Days,
  dailyStats30Series
} from '../src/lib/stats';
import { currentStreak, longestStreak, windowDays, entriesInWindow, toISODate, weekStartISO } from '../src/lib/dates';
import { addDays, startOfDay } from 'date-fns';

const NOW = new Date('2025-06-15T12:00:00');

function entry(date: string, partial: Partial<DayEntry> = {}): DayEntry {
  return {
    id: date,
    date,
    activities: ['trening_akademi'],
    load: 5,
    durationMin: 60,
    pains: [],
    updatedAt: '2025-06-15T12:00:00.000Z',
    ...partial
  };
}

const iso = (offset: number) => toISODate(addDays(startOfDay(NOW), -offset));

describe('windowDays / entriesInWindow', () => {
  it('7-dagers vindu inneholder i dag og 6 dager bakover', () => {
    const days = windowDays(7, [], NOW);
    expect(days).toHaveLength(7);
    expect(days[6]).toBe(iso(0));
    expect(days[0]).toBe(iso(6));
  });

  it('filtrerer poster utenfor vinduet', () => {
    const entries = [entry(iso(0)), entry(iso(3)), entry(iso(40))];
    const inWindow = entriesInWindow(entries, 7, NOW);
    expect(inWindow).toHaveLength(2);
  });
});

describe('computeWindowStats', () => {
  const entries = [
    entry(iso(0), { activities: ['kamp_akademi'], load: 8, pains: [{ bodyPart: 'kne', level: 7 }] }),
    entry(iso(1), { activities: ['trening_hana'], load: 4 }),
    entry(iso(2), { activities: ['hviledag'], load: null }),
    entry(iso(10), { activities: ['egentrening'], load: 6, pains: [{ bodyPart: 'rygg', level: 3 }] })
  ];

  it('teller aktive dager, økter og belastning riktig', () => {
    const s = computeWindowStats(entries, 30, NOW);
    expect(s.activeDays).toBe(3); // hviledag teller ikke
    expect(s.totalSessions).toBe(3);
    expect(s.totalLoad).toBe(8 + 4 + 6);
    expect(s.avgLoad).toBeCloseTo(18 / 3);
    expect(s.maxLoad).toBe(8);
    expect(s.maxLoadDay).toBe(iso(0));
  });

  it('teller smerte per dag og kroppsdel', () => {
    const s = computeWindowStats(entries, 30, NOW);
    expect(s.totalPain).toBe(10);
    expect(s.daysWithPain).toBe(2);
    expect(s.highPainDays).toBe(1);
    expect(s.painByBodyPart.kne.count).toBe(1);
    expect(s.painByBodyPart.kne.maxLevel).toBe(7);
    expect(s.painByBodyPart.rygg.totalLevel).toBe(3);
  });

  it('splitter økter per type (hviledag er ikke en økt)', () => {
    const s = computeWindowStats(entries, 30, NOW);
    expect(s.byType['kamp_akademi']).toBe(1);
    expect(s.byType['trening_hana']).toBe(1);
    expect(s.byType['egentrening']).toBe(1);
    expect(s.byType['hviledag'] ?? 0).toBe(0);
    expect(s.totalSessions).toBe(3);
  });

  it('håndterer brukerdefinerte kategorinøkler', () => {
    const s = computeWindowStats(
      [entry(iso(0), { activities: ['kamp_hana', 'styrketrening'] })],
      7,
      NOW
    );
    expect(s.byType['kamp_hana']).toBe(1);
    expect(s.byType['styrketrening']).toBe(1);
    expect(s.totalSessions).toBe(2);
  });

  it('håndterer tom historikk', () => {
    const s = computeWindowStats([], 7, NOW);
    expect(s.activeDays).toBe(0);
    expect(s.totalLoad).toBe(0);
    expect(s.avgLoad).toBe(0);
    expect(s.avgSleepScore).toBeNull();
    expect(s.avgNutritionScore).toBeNull();
  });

  it('beregner snitt søvn- og næringsscore over dager med verdi', () => {
    const entries = [
      entry(iso(0), { sleepScore: 8, nutritionScore: 6 }),
      entry(iso(1), { sleepScore: 4, nutritionScore: undefined }),
      entry(iso(2), { sleepScore: undefined, nutritionScore: undefined })
    ];
    const s = computeWindowStats(entries, 7, NOW);
    expect(s.avgSleepScore).toBeCloseTo(6); // (8+4)/2
    expect(s.avgNutritionScore).toBeCloseTo(6); // kun én verdi
  });

  it('avgSleepScore/avgNutritionScore er null når ingen har registrert', () => {
    const s = computeWindowStats([entry(iso(0))], 7, NOW);
    expect(s.avgSleepScore).toBeNull();
    expect(s.avgNutritionScore).toBeNull();
  });
});

describe('computeACWR', () => {
  it('beregner forholdet mellom akutt (7d) og kronisk (28d)', () => {
    // 7 dager akutt med load 8, 28 dager kronisk med load 4
    const entries: DayEntry[] = [];
    for (let i = 0; i < 7; i++) entries.push(entry(iso(i), { load: 8 }));
    for (let i = 7; i < 35; i++) entries.push(entry(iso(i), { load: 4 }));
    const { acute, chronic, ratio } = computeACWR(entries, NOW);
    expect(acute).toBeCloseTo(8);
    expect(chronic).toBeCloseTo(4);
    expect(ratio).toBeCloseTo(2);
    expect(acwrZone(ratio)).toBe('danger');
  });

  it('returnerer null ratio når kronisk belastning er 0', () => {
    const entries = [entry(iso(0), { load: 5 }), entry(iso(1), { load: 5 })];
    expect(computeACWR(entries, NOW).ratio).toBeNull();
    expect(acwrZone(null)).toBe('unknown');
  });

  it('teller hviledager som 0 belastning', () => {
    const entries: DayEntry[] = [];
    for (let i = 7; i < 35; i++) entries.push(entry(iso(i), { activities: ['hviledag'], load: null }));
    expect(computeACWR(entries, NOW).chronic).toBe(0);
  });

  it('tåler load = null på aktive dager uten å knekke', () => {
    const entries = [entry(iso(0), { load: null })];
    const { acute } = computeACWR(entries, NOW);
    expect(acute).toBeCloseTo(0);
  });

  it('soner', () => {
    expect(acwrZone(0.5)).toBe('low');
    expect(acwrZone(1.0)).toBe('sweet');
    expect(acwrZone(1.4)).toBe('high');
    expect(acwrZone(1.6)).toBe('danger');
  });
});

describe('streaks', () => {
  it('teller nåværende streak bakover fra i dag', () => {
    const entries = [entry(iso(0)), entry(iso(1)), entry(iso(2)), entry(iso(5))];
    expect(currentStreak(entries, NOW)).toBe(3);
  });

  it('teller lengste streak', () => {
    const entries = [entry(iso(0)), entry(iso(1)), entry(iso(2)), entry(iso(10)), entry(iso(11))];
    expect(longestStreak(entries)).toBe(3);
  });
});

describe('serier', () => {
  it('dailyLoadSeries gir én verdi per dag, 0 på hvile/ikke registrert', () => {
    const entries = [entry(iso(1), { load: 7 }), entry(iso(3), { activities: ['hviledag'], load: null })];
    const series = dailyLoadSeries(entries, 7, NOW);
    expect(series).toHaveLength(7);
    expect(series[6].load).toBe(0); // i dag, ikke registrert
    expect(series[5].load).toBe(7);
    expect(series[3].load).toBe(0); // hviledag
  });

  it('dailyLoadSeries inkluderer varighet (treningstid) per dag', () => {
    const entries = [
      entry(iso(1), { load: 7, durationMin: 90 }),
      entry(iso(2), { load: 5, durationMin: undefined }), // ingen varighet
      entry(iso(3), { activities: ['hviledag'], load: null, durationMin: 45 })
    ];
    const series = dailyLoadSeries(entries, 7, NOW);
    expect(series[5].durationMin).toBe(90); // i går
    expect(series[4].durationMin).toBe(0); // i forigårs: ikke ført
    expect(series[3].durationMin).toBe(0); // hviledag teller ikke
    expect(series[6].durationMin).toBe(0); // ikke registrert
  });

  it('dailyLoadSeries inkluderer søvn- og næringsscore per dag (0 = ikke registrert)', () => {
    const entries = [
      entry(iso(1), { sleepScore: 8, nutritionScore: 6 }),
      entry(iso(2), { sleepScore: undefined, nutritionScore: undefined })
    ];
    const series = dailyLoadSeries(entries, 7, NOW);
    expect(series[5].sleepScore).toBe(8);
    expect(series[5].nutritionScore).toBe(6);
    expect(series[4].sleepScore).toBe(0);
    expect(series[4].nutritionScore).toBe(0);
    expect(series[6].sleepScore).toBe(0); // ikke registrert dag
    expect(series[6].nutritionScore).toBe(0);
  });

  it('dailyLoadSeries tar med søvn/næring også på hviledager', () => {
    const entries = [
      entry(iso(1), { activities: ['hviledag'], load: null, sleepScore: 9, nutritionScore: 7 })
    ];
    const series = dailyLoadSeries(entries, 7, NOW);
    expect(series[5].load).toBe(0); // hviledag
    expect(series[5].sleepScore).toBe(9);
    expect(series[5].nutritionScore).toBe(7);
  });

  it('weeklyLoadSeries summerer per uke (inkl. varighet)', () => {
    const entries = [entry(iso(0), { load: 5, durationMin: 60 }), entry(iso(1), { load: 5, durationMin: 30 }), entry(iso(9), { load: 4 })];
    const weeks = weeklyLoadSeries(entries, 4, NOW);
    const thisWeek = weeks[weeks.length - 1];
    expect(thisWeek.totalLoad).toBe(10);
    expect(thisWeek.sessions).toBe(2);
    expect(thisWeek.totalDurationMin).toBe(90);
  });

  it('heatmapData dekker alle dager i vinduet', () => {
    const entries = [entry(iso(0), { load: 6, pains: [{ bodyPart: 'fot', level: 2 }] })];
    const heat = heatmapData(entries, 30, NOW);
    expect(heat).toHaveLength(30);
    expect(heat[29].load).toBe(6);
    expect(heat[29].hasPain).toBe(true);
  });

  it('loadVsPain hopper over hviledager og ikke-registrerte dager', () => {
    const entries = [
      entry(iso(0), { load: 6, pains: [{ bodyPart: 'kne', level: 4 }] }),
      entry(iso(1), { activities: ['hviledag'], load: null })
    ];
    const data = loadVsPain(entries, 7, NOW);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ load: 6, pain: 4 });
  });

  it('weeklyTrendSeries aggregerer per uke: snitt belastning/smerte, sum varighet', () => {
    // NOW = 2025-06-15 (søndag). Siste 14 dager: 2025-06-02 (man) … 2025-06-15 (søn)
    // Uke 1: 02.06–08.06, uke 2: 09.06–15.06
    const entries = [
      entry('2025-06-02', { load: 8, durationMin: 60, pains: [{ bodyPart: 'kne', level: 4 }] }),
      entry('2025-06-04', { load: 4, durationMin: 30, pains: [{ bodyPart: 'kne', level: 2 }] }),
      entry('2025-06-09', { load: 6, durationMin: 90 }),
      entry('2025-06-15', { load: 10, durationMin: 45 }) // i dag, søndag i uke 2
    ];
    const weeks = weeklyTrendSeries(entries, 14, NOW);
    expect(weeks).toHaveLength(2);
    // Uke 1 starter mandag 2025-06-02
    expect(weeks[0].weekStart).toBe('2025-06-02');
    // snitt belastning: (8 + 0 + 4 + 0 + 0 + 0 + 0) / 7 = 12/7
    expect(weeks[0].load).toBeCloseTo(12 / 7);
    // snitt smerte: (4 + 0 + 2) / 7 = 6/7
    expect(weeks[0].pain).toBeCloseTo(6 / 7);
    // sum varighet
    expect(weeks[0].durationMin).toBe(90);
    // Uke 2 starter mandag 2025-06-09 og inneholder søndag 15.06
    expect(weeks[1].weekStart).toBe('2025-06-09');
    expect(weeks[1].load).toBeCloseTo(16 / 7);
    expect(weeks[1].pain).toBeCloseTo(0);
    expect(weeks[1].durationMin).toBe(135);
  });

  it('weeklyTrendSeries aggregerer søvn og næring per uke (snitt per dag)', () => {
    const entries = [
      entry('2025-06-02', { sleepScore: 8, nutritionScore: 6 }),
      entry('2025-06-04', { sleepScore: 4, nutritionScore: 8 })
    ];
    const weeks = weeklyTrendSeries(entries, 7, NOW); // én uke: 09.06–15.06? nei – siste 7 dager
    // Siste 7 dager fra 15.06 = 09.06–15.06, så 02.06/04.06 faller utenfor.
    // Bruk 14 dager for å dekke begge ukene.
    const weeks14 = weeklyTrendSeries(entries, 14, NOW);
    expect(weeks14).toHaveLength(2);
    // Uke 1 (02.06–08.06): søvn (8+0+4+0+0+0+0)/7 = 12/7, næring (6+0+8+0+0+0+0)/7 = 14/7
    expect(weeks14[0].sleepScore).toBeCloseTo(12 / 7);
    expect(weeks14[0].nutritionScore).toBeCloseTo(14 / 7);
    // Uke 2 (09.06–15.06): ingen registreringer
    expect(weeks14[1].sleepScore).toBeCloseTo(0);
    expect(weeks14[1].nutritionScore).toBeCloseTo(0);
    expect(weeks).toHaveLength(1); // kun én uke i 7-dagers vindu
  });

  it('weeklyTrendSeries runder 90 dager opp til 13 hele uker', () => {
    const weeks = weeklyTrendSeries([], 90, NOW);
    expect(weeks).toHaveLength(13);
    // Første uke starter mandagen i uka 89 dager før i dag
    expect(weeks[0].weekStart).toBe(weekStartISO(iso(89)));
    // Siste uke starter mandagen i inneværende uke
    expect(weeks[12].weekStart).toBe(weekStartISO(iso(0)));
  });
});

describe('weekStartISO (norsk uke: mandag–søndag)', () => {
  it('returnerer mandag for alle dager i samme uke', () => {
    // 2025-06-09 er en mandag
    expect(weekStartISO('2025-06-09')).toBe('2025-06-09'); // man
    expect(weekStartISO('2025-06-10')).toBe('2025-06-09'); // tir
    expect(weekStartISO('2025-06-14')).toBe('2025-06-09'); // lør
    expect(weekStartISO('2025-06-15')).toBe('2025-06-09'); // søn
  });

  it('gir neste mandag for søndag (ikke søndag selv)', () => {
    // 2025-06-15 er søndag — uka starter mandag 09.06, ikke søndag 15.06
    expect(weekStartISO('2025-06-15')).not.toBe('2025-06-15');
    expect(weekStartISO('2025-06-16')).toBe('2025-06-16'); // neste mandag
  });
});

describe('varsler og endring', () => {
  it('consecutiveHighPainDays teller sammenhengende dager med smerte >= 6', () => {
    const entries = [
      entry(iso(0), { pains: [{ bodyPart: 'kne', level: 7 }] }),
      entry(iso(1), { pains: [{ bodyPart: 'kne', level: 6 }] }),
      entry(iso(2), { pains: [{ bodyPart: 'kne', level: 3 }] })
    ];
    expect(consecutiveHighPainDays(entries, 6, NOW)).toBe(2);
  });

  it('loadChangePercent sammenligner to perioder', () => {
    const entries: DayEntry[] = [];
    for (let i = 0; i < 7; i++) entries.push(entry(iso(i), { load: 10 })); // denne uken: 70
    for (let i = 7; i < 14; i++) entries.push(entry(iso(i), { load: 5 })); // forrige uke: 35
    expect(loadChangePercent(entries, 7, NOW)).toBeCloseTo(100);
  });

  it('loadChangePercent er null når forrige periode er 0', () => {
    const entries = [entry(iso(0), { load: 5 })];
    expect(loadChangePercent(entries, 7, NOW)).toBeNull();
  });
});

describe('streaks uten i dag (v2)', () => {
  it('teller streak bakover fra i går når i dag ikke er loggført', () => {
    const entries = [entry(iso(1)), entry(iso(2)), entry(iso(3)), entry(iso(6))];
    expect(currentStreak(entries, NOW)).toBe(3);
  });

  it('returnerer 0 når verken i dag eller i går er loggført', () => {
    const entries = [entry(iso(2)), entry(iso(3))];
    expect(currentStreak(entries, NOW)).toBe(0);
  });
});

describe('hoursTrainedLast7Days', () => {
  it('ekskluderer i dag når i dag ikke er loggført (teller dag 1–7 bakover)', () => {
    const entries = [
      entry(iso(1), { durationMin: 60 }),
      entry(iso(7), { durationMin: 90 }), // inkludert fordi i dag mangler
      entry(iso(8), { durationMin: 120 }) // utenfor
    ];
    const r = hoursTrainedLast7Days(entries, NOW);
    expect(r.includesToday).toBe(false);
    expect(r.minutes).toBe(150);
    expect(r.hours).toBeCloseTo(2.5);
  });

  it('inkluderer i dag når i dag er loggført (teller dag 0–6 bakover)', () => {
    const entries = [
      entry(iso(0), { durationMin: 60 }),
      entry(iso(6), { durationMin: 60 }),
      entry(iso(7), { durationMin: 90 }) // utenfor når i dag er med
    ];
    const r = hoursTrainedLast7Days(entries, NOW);
    expect(r.includesToday).toBe(true);
    expect(r.minutes).toBe(120);
    expect(r.hours).toBeCloseTo(2);
  });

  it('ekskluderer hviledager fra treningstid', () => {
    const entries = [
      entry(iso(0), { activities: ['hviledag'], load: null, durationMin: 60 }),
      entry(iso(1), { durationMin: 90 })
    ];
    const r = hoursTrainedLast7Days(entries, NOW);
    expect(r.includesToday).toBe(true);
    expect(r.minutes).toBe(90);
  });
});

describe('dayLoadAU & computeAUACWR & weeklyLoadACWRSeries', () => {
  it('beregner dags-AU som load × durationMin og 0 på hviledag/manglende data', () => {
    expect(dayLoadAU(entry(iso(0), { load: 7, durationMin: 60 }))).toBe(420);
    expect(dayLoadAU(entry(iso(0), { activities: ['hviledag'], load: null, durationMin: 60 }))).toBe(0);
    expect(dayLoadAU(entry(iso(0), { load: 7, durationMin: undefined }))).toBe(0);
    expect(dayLoadAU(entry(iso(0), { load: null, durationMin: 60 }))).toBe(0);
  });

  it('acwrZoneAU klassifiserer ≥ 1,5 som danger, 1,3–1,5 som high, 0,8–1,3 som sweet, < 0,8 som low', () => {
    expect(acwrZoneAU(null)).toBe('unknown');
    expect(acwrZoneAU(0.79)).toBe('low');
    expect(acwrZoneAU(0.8)).toBe('sweet');
    expect(acwrZoneAU(1.3)).toBe('sweet');
    expect(acwrZoneAU(1.31)).toBe('high');
    expect(acwrZoneAU(1.49)).toBe('high');
    expect(acwrZoneAU(1.5)).toBe('danger');
  });

  it('computeAUACWR beregner ukentlig AU mot 4-ukers kronisk snitt', () => {
    const entries: DayEntry[] = [];
    // Akutt uke (dag 0..6): 2 økter à 600 AU = 1200 AU
    entries.push(entry(iso(0), { load: 10, durationMin: 60 }));
    entries.push(entry(iso(2), { load: 10, durationMin: 60 }));
    // Kronisk (dag 7..34): 1 økt per uke à 800 AU -> snitt 800 AU/uke
    for (const off of [8, 15, 22, 29]) {
      entries.push(entry(iso(off), { load: 8, durationMin: 100 }));
    }
    const res = computeAUACWR(entries, NOW);
    expect(res.acute).toBe(1200);
    expect(res.chronic).toBe(800);
    expect(res.ratio).toBeCloseTo(1.5);
    expect(res.zone).toBe('danger');
  });

  it('weeklyLoadACWRSeries returnerer antall uker med 4-ukers kronisk snitt og bånd', () => {
    const entries: DayEntry[] = [];
    // 6 uker bakover med jevn belastning (1000 AU per uke)
    for (let w = 0; w < 6; w++) {
      entries.push(entry(iso(w * 7), { load: 10, durationMin: 100 }));
    }
    const series = weeklyLoadACWRSeries(entries, 4, NOW);
    expect(series).toHaveLength(4);
    const last = series[series.length - 1];
    expect(last.weeklyLoadAU).toBe(1000);
    expect(last.chronicLoadAU).toBe(1000);
    expect(last.acwr).toBeCloseTo(1.0);
    expect(last.zone).toBe('sweet');
    expect(last.bandLow).toBe(800);
    expect(last.bandSweet).toBe(500); // 1300 - 800
    expect(last.bandAmber).toBe(200); // 1500 - 1300
  });
});

describe('computeReadiness (Goldilocks-flagg)', () => {
  it('gir Nivå 1 / Tren som normalt når alt er grønt', () => {
    const entries: DayEntry[] = [];
    for (let w = 0; w < 5; w++) {
      entries.push(entry(iso(w * 7), { load: 6, durationMin: 60, sleepScore: 8, nutritionScore: 8 }));
    }
    const r = computeReadiness(entries, NOW);
    expect(r.level).toBe(1);
    expect(r.call).toBe('normal');
    expect(r.sleep.status).toBe('green');
    expect(r.nutrition.status).toBe('green');
    expect(r.pain.status).toBe('green');
    expect(r.acwr.status).toBe('green');
  });

  it('gir Nivå 1 / Rom for å øke når ACWR < 0,8 og søvn/næring/smerte er grønn', () => {
    const entries: DayEntry[] = [
      entry(iso(0), { load: 3, durationMin: 30, sleepScore: 8, nutritionScore: 8 }), // 90 AU
      entry(iso(8), { load: 8, durationMin: 90 }),
      entry(iso(15), { load: 8, durationMin: 90 }),
      entry(iso(22), { load: 8, durationMin: 90 }),
      entry(iso(29), { load: 8, durationMin: 90 })
    ];
    const r = computeReadiness(entries, NOW);
    expect(r.level).toBe(1);
    expect(r.call).toBe('push');
    expect(r.acwr.zone).toBe('low');
  });

  it('bytter til Nivå 2 (Tilpass belastning) ved ACWR i gul sone (1,3–1,5)', () => {
    const entries: DayEntry[] = [
      entry(iso(0), { load: 7, durationMin: 100, sleepScore: 8, nutritionScore: 8 }), // 700 AU
      entry(iso(1), { load: 7, durationMin: 100, sleepScore: 8, nutritionScore: 8 }), // +700 = 1400 AU
      entry(iso(8), { load: 10, durationMin: 100 }),
      entry(iso(15), { load: 10, durationMin: 100 }),
      entry(iso(22), { load: 10, durationMin: 100 }),
      entry(iso(29), { load: 10, durationMin: 100 }) // chronic = 1000 AU -> ACWR = 1.4
    ];
    const r = computeReadiness(entries, NOW);
    expect(r.level).toBe(2);
    expect(r.call).toBe('modify');
    expect(r.acwr.status).toBe('amber');
  });

  it('bytter til Nivå 2 (Ro ned) ved ACWR ≥ 1,5', () => {
    const entries: DayEntry[] = [
      entry(iso(0), { load: 8, durationMin: 100, sleepScore: 8, nutritionScore: 8 }),
      entry(iso(1), { load: 8, durationMin: 100, sleepScore: 8, nutritionScore: 8 }), // 1600 AU
      entry(iso(8), { load: 10, durationMin: 100 }),
      entry(iso(15), { load: 10, durationMin: 100 }),
      entry(iso(22), { load: 10, durationMin: 100 }),
      entry(iso(29), { load: 10, durationMin: 100 }) // chronic = 1000 AU -> ACWR = 1.6
    ];
    const r = computeReadiness(entries, NOW);
    expect(r.level).toBe(2);
    expect(r.call).toBe('recover');
    expect(r.acwr.status).toBe('red');
  });

  it('bytter til Nivå 2 ved moderat/sterk smerte eller lav søvn/næring', () => {
    const moderatePain = computeReadiness([
      entry(iso(0), { pains: [{ bodyPart: 'kne', level: 4 }], sleepScore: 8, nutritionScore: 8 })
    ], NOW);
    expect(moderatePain.level).toBe(2);
    expect(moderatePain.call).toBe('modify');
    expect(moderatePain.pain.status).toBe('amber');

    const highPain = computeReadiness([
      entry(iso(0), { pains: [{ bodyPart: 'kne', level: 7 }], sleepScore: 8, nutritionScore: 8 })
    ], NOW);
    expect(highPain.level).toBe(2);
    expect(highPain.call).toBe('recover');
    expect(highPain.pain.status).toBe('red');

    const lowSleep = computeReadiness([
      entry(iso(0), { sleepScore: 4, nutritionScore: 8 })
    ], NOW);
    expect(lowSleep.level).toBe(2);
    expect(lowSleep.call).toBe('modify');
    expect(lowSleep.sleep.status).toBe('red');
  });
});

describe('rpeByActivitySeries, activityRpeSummaries & dailyStats30Series', () => {
  it('filtrerer RPE-trend etter aktivitetstype og hopper over hviledag', () => {
    const entries = [
      entry(iso(5), { activities: ['trening_akademi'], load: 6, durationMin: 60 }),
      entry(iso(3), { activities: ['kamp_akademi', 'egentrening'], load: 9, durationMin: 90 }),
      entry(iso(2), { activities: ['hviledag'], load: null }),
      entry(iso(1), { activities: ['trening_akademi'], load: 7, durationMin: 75 })
    ];
    const all = rpeByActivitySeries(entries, 'all', 30, NOW);
    expect(all).toHaveLength(3);
    expect(all.map((p) => p.rpe)).toEqual([6, 9, 7]);

    const trening = rpeByActivitySeries(entries, 'trening_akademi', 30, NOW);
    expect(trening).toHaveLength(2);
    expect(trening.map((p) => p.rpe)).toEqual([6, 7]);
  });

  it('oppsummerer RPE og varighet per aktivitetstype', () => {
    const entries = [
      entry(iso(5), { activities: ['trening_akademi'], load: 6, durationMin: 60 }),
      entry(iso(1), { activities: ['trening_akademi'], load: 8, durationMin: 90 }),
      entry(iso(2), { activities: ['kamp_akademi'], load: 9, durationMin: 80 })
    ];
    const sum = activityRpeSummaries(entries, 90, NOW);
    expect(sum[0].key).toBe('trening_akademi');
    expect(sum[0].count).toBe(2);
    expect(sum[0].avgRpe).toBeCloseTo(7);
    expect(sum[0].maxRpe).toBe(8);
    expect(sum[0].avgDurationMin).toBeCloseTo(75);
  });

  it('dailyStats30Series returnerer 30 dager med AU-belastning og null for manglende søvn/næring', () => {
    const entries = [
      entry(iso(0), { load: 7, durationMin: 60, sleepScore: 8, nutritionScore: 7 }),
      entry(iso(2), { activities: ['hviledag'], load: null, sleepScore: 9 })
    ];
    const s = dailyStats30Series(entries, 30, NOW);
    expect(s).toHaveLength(30);
    expect(s[29].loadAU).toBe(420);
    expect(s[29].durationMin).toBe(60);
    expect(s[29].sleepScore).toBe(8);
    expect(s[29].nutritionScore).toBe(7);
    expect(s[28].loadAU).toBe(0);
    expect(s[28].sleepScore).toBeNull();
    expect(s[27].loadAU).toBe(0);
    expect(s[27].sleepScore).toBe(9);
    expect(s[27].nutritionScore).toBeNull();
  });
});
