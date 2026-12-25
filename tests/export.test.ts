import { describe, expect, it } from 'vitest';
import type { Category, V2Data } from '../src/lib/types';
import { buildBackup, buildCsv, parseBackup } from '../src/lib/export';

const categories: Category[] = [
  {
    kind: 'activity',
    key: 'kamp_akademi',
    label: 'Kamp – akademi',
    sortOrder: 10,
    active: true,
    updatedAt: '2025-01-01T00:00:00.000Z'
  }
];

const v2Data: V2Data = {
  sessions: [
    {
      id: 's1',
      date: '2026-12-26',
      activity: 'kamp_akademi',
      rpe: 8,
      durationMin: 70,
      note: 'God kamp',
      updatedAt: '2026-12-26T18:00:00.000Z'
    }
  ],
  injuries: [
    {
      id: 'i1',
      date: '2026-12-26',
      bodyPart: 'kne',
      pain: 5,
      note: 'Litt stiv',
      updatedAt: '2026-12-26T18:30:00.000Z'
    }
  ],
  dailyEntries: [
    {
      id: 'd1',
      date: '2026-12-26',
      sleepScore: 8,
      sleepHours: 9,
      nutritionScore: 7,
      restDay: false,
      updatedAt: '2026-12-26T20:00:00.000Z'
    }
  ]
};

describe('backup roundtrip (v4 + legacy v1–v3)', () => {
  it('bygger og parser v4-backup uten datatap', () => {
    const backup = buildBackup(v2Data, categories);
    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.version).toBe(4);
    expect(parsed.categories).toEqual(categories);
    expect(parsed.sessions).toEqual(v2Data.sessions);
    expect(parsed.injuries).toEqual(v2Data.injuries);
    expect(parsed.dailyEntries).toEqual(v2Data.dailyEntries);
  });

  it('konverterer eldre v3-backups automatisk til v2-struktur', () => {
    const legacyV3 = {
      format: 'belast-backup',
      version: 3,
      exportedAt: '2026-12-01T00:00:00.000Z',
      categories,
      entries: [
        {
          id: '2026-12-01',
          date: '2026-12-01',
          activities: ['trening_hana', 'gym'],
          load: 7,
          durationMin: 150,
          sleepScore: 8,
          nutritionScore: 7,
          pains: [{ bodyPart: 'fot', level: 3 }],
          updatedAt: '2026-12-01T20:00:00.000Z'
        }
      ]
    };
    const parsed = parseBackup(JSON.stringify(legacyV3));
    expect(parsed.version).toBe(3);
    expect(parsed.sessions).toHaveLength(2);
    expect(parsed.injuries).toHaveLength(1);
    expect(parsed.dailyEntries).toHaveLength(1);
    expect(parsed.dailyEntries[0].restDay).toBe(false);
  });

  it('avviser ugyldige filer', () => {
    expect(() => parseBackup('{"format":"nope"}')).toThrow();
    expect(() => parseBackup('ikke json')).toThrow();
  });
});

describe('buildCsv (v2)', () => {
  it('inkluderer økt, skade, sRPE AU og søvntimer', () => {
    const csv = buildCsv(v2Data, categories);
    expect(csv).toContain('sRPE (AU)');
    expect(csv).toContain('Søvn (timer)');
    expect(csv).toContain('"Økt"');
    expect(csv).toContain('"560"'); // 8 * 70
    expect(csv).toContain('"9"'); // sleepHours
    expect(csv).toContain('"Skade"');
  });
});
