import { describe, expect, it } from 'vitest';
import { convertLegacyDayEntry, splitDayActivities } from '../src/lib/migrationSplit';
import type { DayEntry } from '../src/lib/types';

describe('splitDayActivities', () => {
  it('returnerer tom liste for hviledag eller tom aktivitetsliste', () => {
    expect(splitDayActivities([], null, undefined)).toEqual([]);
    expect(splitDayActivities(['hviledag'], null, 60)).toEqual([]);
  });

  it('bevarer original varighet og RPE på én-aktivitetsdag', () => {
    expect(splitDayActivities(['trening_hana'], 7, 95)).toEqual([
      { activity: 'trening_hana', rpe: 7, durationMin: 95, flags: [] }
    ]);
  });

  it('flagger og bruker default 5 når én-aktivitetsdag mangler load', () => {
    expect(splitDayActivities(['egentrening'], null, 45)).toEqual([
      { activity: 'egentrening', rpe: 5, durationMin: 45, flags: ['null_load_defaulted'] }
    ]);
  });

  it('splitter trening_hana + egentrening med faste 90 min og resten til egentrening', () => {
    const res = splitDayActivities(['trening_hana', 'egentrening'], 7, 150);
    expect(res).toEqual([
      { activity: 'trening_hana', rpe: 7, durationMin: 90, flags: [] },
      { activity: 'egentrening', rpe: 5, durationMin: 60, flags: [] }
    ]);
  });

  it('gir gym −2 for fler-økt og ytterligere −2 ved kamp/trening (totalt −4), clampa til min 1', () => {
    const res = splitDayActivities(['gym', 'trening_hana', 'egentrening'], 3, 210);
    const gym = res.find((r) => r.activity === 'gym')!;
    const trening = res.find((r) => r.activity === 'trening_hana')!;
    const egen = res.find((r) => r.activity === 'egentrening')!;

    expect(trening).toMatchObject({ rpe: 3, durationMin: 90 });
    expect(gym).toMatchObject({ rpe: 1, durationMin: 60, flags: ['rpe_clamped'] });
    expect(egen).toMatchObject({ rpe: 1, durationMin: 60 });
  });

  it('gir gym kun −2 når det ikke er kamp/trening samme dag', () => {
    const res = splitDayActivities(['gym', 'egentrening'], 7, 120);
    expect(res.find((r) => r.activity === 'gym')).toMatchObject({ rpe: 5, durationMin: 60 });
    expect(res.find((r) => r.activity === 'egentrening')).toMatchObject({ rpe: 7, durationMin: 60 });
  });

  it('gir styrketrening −2 ved kamp/trening, ellers uendret RPE', () => {
    const withTrening = splitDayActivities(['styrketrening', 'kamp_akademi'], 8, 130);
    expect(withTrening.find((r) => r.activity === 'styrketrening')).toMatchObject({ rpe: 6, durationMin: 60 });
    expect(withTrening.find((r) => r.activity === 'kamp_akademi')).toMatchObject({ rpe: 8, durationMin: 70 });

    const withoutTrening = splitDayActivities(['styrketrening', 'egentrening'], 6, 105);
    expect(withoutTrening.find((r) => r.activity === 'styrketrening')).toMatchObject({ rpe: 6, durationMin: 60 });
    expect(withoutTrening.find((r) => r.activity === 'egentrening')).toMatchObject({ rpe: 6, durationMin: 45 });
  });

  it('tilordner restminutter i prioritert rekkefølge når egentrening mangler', () => {
    const res = splitDayActivities(['trening_hana', 'gym'], 7, 250);
    expect(res.find((r) => r.activity === 'trening_hana')).toMatchObject({ rpe: 7, durationMin: 90, flags: [] });
    expect(res.find((r) => r.activity === 'gym')).toMatchObject({
      rpe: 3,
      durationMin: 160,
      flags: ['leftover_reassigned']
    });

    const noGym = splitDayActivities(['trening_akademi', 'styrketrening'], 8, 180);
    expect(noGym.find((r) => r.activity === 'styrketrening')).toMatchObject({
      rpe: 6,
      durationMin: 90,
      flags: ['leftover_reassigned']
    });
  });

  it('lar annet / egendefinert kategori absorbere restminutter hvis egentrening mangler', () => {
    const res = splitDayActivities(['trening_hana', 'annet'], 6, 130);
    expect(res.find((r) => r.activity === 'trening_hana')).toMatchObject({ rpe: 6, durationMin: 90 });
    expect(res.find((r) => r.activity === 'annet')).toMatchObject({ rpe: 4, durationMin: 40 });
  });

  it('flagger når faste varigheter overstiger duration_min eller duration_min mangler', () => {
    const over = splitDayActivities(['trening_hana', 'gym', 'egentrening'], 7, 120);
    expect(over.every((r) => r.flags.includes('fixed_exceeds_duration'))).toBe(true);
    expect(over.find((r) => r.activity === 'egentrening')?.durationMin).toBe(0);

    const nullDur = splitDayActivities(['trening_hana', 'egentrening'], 7, undefined);
    expect(nullDur.every((r) => r.flags.includes('null_duration'))).toBe(true);
    expect(nullDur.find((r) => r.activity === 'egentrening')?.durationMin).toBe(0);
  });
});

describe('convertLegacyDayEntry', () => {
  it('konverterer DayEntry til sessions, injuries og dailyEntry', () => {
    let seq = 0;
    const idGen = () => `id-${++seq}`;
    const entry: DayEntry = {
      id: '2026-12-09',
      date: '2026-12-09',
      activities: ['egentrening', 'gym', 'trening_hana'],
      load: 7,
      durationMin: 210,
      sleepScore: 9,
      nutritionScore: 7,
      pains: [{ bodyPart: 'kne', level: 4, note: 'Støl' }],
      note: 'Fin dag',
      updatedAt: '2026-12-09T20:00:00.000Z'
    };
    const out = convertLegacyDayEntry(entry, idGen);
    expect(out.dailyEntry).toMatchObject({
      date: '2026-12-09',
      sleepScore: 9,
      sleepHours: undefined,
      nutritionScore: 7,
      restDay: false,
      note: 'Fin dag'
    });
    expect(out.sessions).toHaveLength(3);
    expect(out.sessions.reduce((s, x) => s + (x.durationMin ?? 0), 0)).toBe(210);
    expect(out.injuries).toEqual([
      {
        id: 'id-5',
        date: '2026-12-09',
        bodyPart: 'kne',
        pain: 4,
        note: 'Støl',
        updatedAt: '2026-12-09T20:00:00.000Z'
      }
    ]);
  });

  it('setter restDay=true for hviledag og genererer 0 økter', () => {
    const out = convertLegacyDayEntry({
      id: '2026-12-10',
      date: '2026-12-10',
      activities: ['hviledag'],
      load: null,
      sleepScore: 8,
      nutritionScore: 8,
      pains: [],
      updatedAt: '2026-12-10T20:00:00.000Z'
    });
    expect(out.dailyEntry.restDay).toBe(true);
    expect(out.sessions).toEqual([]);
    expect(out.injuries).toEqual([]);
  });
});
