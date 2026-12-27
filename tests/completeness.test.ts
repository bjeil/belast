import { describe, expect, it } from 'vitest';
import {
  deriveMissingStartDate,
  earliestLoggedDate,
  getCompleteDates,
  getDayStatus,
  getIncompleteActionDays,
  getMissingFieldsForDay,
  isEffectiveRestDay
} from '../src/lib/completeness';
import type { DailyEntry, InjuryEntry, SessionEntry, V2Data } from '../src/lib/types';

const makeSession = (date: string, id = 's1'): SessionEntry => ({
  id,
  date,
  activity: 'trening_akademi',
  rpe: 6,
  durationMin: 90,
  updatedAt: `${date}T18:00:00.000Z`
});

const makeInjury = (date: string, id = 'i1'): InjuryEntry => ({
  id,
  date,
  bodyPart: 'kne',
  pain: 4,
  updatedAt: `${date}T18:00:00.000Z`
});

const makeDaily = (date: string, overrides: Partial<DailyEntry> = {}): DailyEntry => ({
  id: `d-${date}`,
  date,
  restDay: false,
  updatedAt: `${date}T20:00:00.000Z`,
  ...overrides
});

describe('isEffectiveRestDay', () => {
  it('er true bare når restDay=true og det ikke finnes noen økter', () => {
    expect(isEffectiveRestDay([], makeDaily('2026-12-20', { restDay: true }))).toBe(true);
    expect(isEffectiveRestDay([makeSession('2026-12-20')], makeDaily('2026-12-20', { restDay: true }))).toBe(false);
    expect(isEffectiveRestDay([], makeDaily('2026-12-20', { restDay: false }))).toBe(false);
  });
});

describe('getDayStatus', () => {
  it('markerer fremtidige dager som future', () => {
    expect(getDayStatus('2026-12-30', [], [], undefined, '2026-12-25')).toBe('future');
  });

  it('krever IKKE sleepHours før 2026-12-26', () => {
    const daily = makeDaily('2026-12-25', { sleepScore: 8, nutritionScore: 7 });
    expect(getDayStatus('2026-12-25', [makeSession('2026-12-25')], [], daily, '2026-12-25')).toBe('complete');
    expect(getDayStatus('2026-12-25', [], [], { ...daily, restDay: true }, '2026-12-25')).toBe('complete');
  });

  it('krever sleepHours fra og med 2026-12-26', () => {
    const withoutHours = makeDaily('2026-12-26', { sleepScore: 8, nutritionScore: 7 });
    expect(getDayStatus('2026-12-26', [makeSession('2026-12-26')], [], withoutHours, '2026-12-26')).toBe('incomplete');

    const withHours = makeDaily('2026-12-26', { sleepScore: 8, sleepHours: 8, nutritionScore: 7 });
    expect(getDayStatus('2026-12-26', [makeSession('2026-12-26')], [], withHours, '2026-12-26')).toBe('complete');
    expect(getDayStatus('2026-12-26', [], [], { ...withHours, restDay: true }, '2026-12-26')).toBe('complete');
  });

  it('behandler sleepHours=0 som utfylt verdi (ikke manglende)', () => {
    const daily = makeDaily('2026-12-26', { sleepScore: 1, sleepHours: 0, nutritionScore: 5, restDay: true });
    expect(getDayStatus('2026-12-26', [], [], daily, '2026-12-26')).toBe('complete');
  });

  it('markerer tomme tidligere dager fra 2026-11-16 som missing, og før det som empty', () => {
    expect(getDayStatus('2026-11-15', [], [], undefined, '2026-12-25')).toBe('empty');
    expect(getDayStatus('2026-11-16', [], [], undefined, '2026-12-25')).toBe('missing');
    expect(getDayStatus('2026-12-24', [], [], undefined, '2026-12-25')).toBe('missing');
    expect(getDayStatus('2026-12-25', [], [], undefined, '2026-12-25')).toBe('empty');
  });

  it('markerer dag med kun skade eller delvis data som incomplete', () => {
    expect(getDayStatus('2026-12-20', [], [makeInjury('2026-12-20')], undefined, '2026-12-25')).toBe('incomplete');
    expect(getDayStatus('2026-12-20', [makeSession('2026-12-20')], [], undefined, '2026-12-25')).toBe('incomplete');
    expect(
      getDayStatus('2026-12-20', [], [], makeDaily('2026-12-20', { sleepScore: 7, nutritionScore: 8 }), '2026-12-25')
    ).toBe('incomplete');
  });
});

describe('getIncompleteActionDays & getCompleteDates', () => {
  it('returnerer kun tidligere ufullstendige/manglende dager (ekskl. i dag) for Hjem-CTA', () => {
    const data: V2Data = {
      sessions: [makeSession('2026-12-24'), makeSession('2026-12-23')],
      injuries: [],
      dailyEntries: [
        makeDaily('2026-12-24', { sleepScore: 8, nutritionScore: 8 }), // complete
        makeDaily('2026-12-23', { sleepScore: 8 }) // incomplete (mangler næring)
      ]
    };
    const now = new Date('2026-12-25T12:00:00');
    // 25.12 (i dag) utelates, 4 tidligere dager sjekkes: 24.12 (complete, utelates), 23.12 (incomplete), 22.12 og 21.12 (missing)
    expect(getIncompleteActionDays(data, 4, now)).toEqual([
      { date: '2026-12-23', status: 'incomplete' },
      { date: '2026-12-22', status: 'missing' },
      { date: '2026-12-21', status: 'missing' }
    ]);
    // Standardvindu er 3 tidligere dager (24.12, 23.12, 22.12)
    expect(getIncompleteActionDays(data, undefined, now)).toEqual([
      { date: '2026-12-23', status: 'incomplete' },
      { date: '2026-12-22', status: 'missing' }
    ]);
    // Også når i dag er delvis logget (incomplete), skal i dag fortsatt utelates
    const withIncompleteToday: V2Data = {
      ...data,
      dailyEntries: [...data.dailyEntries, makeDaily('2026-12-25', { sleepScore: 7 })]
    };
    expect(getIncompleteActionDays(withIncompleteToday, 3, now)).toEqual([
      { date: '2026-12-23', status: 'incomplete' },
      { date: '2026-12-22', status: 'missing' }
    ]);
    expect(getCompleteDates(data, '2026-12-25')).toEqual(['2026-12-24']);
  });

  it('utleder startdato dynamisk og lister manglende felter', () => {
    const empty: V2Data = { sessions: [], injuries: [], dailyEntries: [] };
    expect(earliestLoggedDate(empty)).toBeNull();
    expect(deriveMissingStartDate(empty)).toBeNull();
    expect(deriveMissingStartDate(empty, '2026-12-20')).toBe('2026-12-20');
    expect(getDayStatus('2026-12-20', [], [], undefined, '2026-12-25', null)).toBe('empty');

    const withOne: V2Data = {
      sessions: [makeSession('2026-12-23')],
      injuries: [],
      dailyEntries: []
    };
    expect(deriveMissingStartDate(withOne)).toBe('2026-12-23');
    expect(getIncompleteActionDays(withOne, 5, new Date('2026-12-25T12:00:00'), '2026-12-23')).toEqual([
      { date: '2026-12-24', status: 'missing' },
      { date: '2026-12-23', status: 'incomplete' }
    ]);

    expect(getMissingFieldsForDay('2026-12-25', [], undefined)).toEqual([
      'økt eller hviledag',
      'søvnkvalitet',
      'næringskvalitet'
    ]);
    expect(getMissingFieldsForDay('2026-12-26', [makeSession('2026-12-26')], makeDaily('2026-12-26', { sleepScore: 8, nutritionScore: 7 }))).toEqual([
      'søvnlengde (timer)'
    ]);
  });
});
