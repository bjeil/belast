import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Category, V2Data } from '../src/lib/types';
import {
  buildBackup,
  buildCsv,
  buildFullXlsx,
  buildShareFilename,
  buildShareJson,
  buildShareSummary,
  buildSimplifiedXlsx,
  computeShareMetrics,
  filterV2DataByRange,
  isValidDateRange,
  parseBackup,
  resolveDateRange,
  shareExport
} from '../src/lib/export';
import { XLSX_MIME_TYPE } from '../src/lib/xlsx';
import { usernameToEmail } from '../src/lib/supabase';

const categories: Category[] = [
  {
    id: 42,
    userId: 'secret-user-uuid',
    dirty: true,
    kind: 'activity',
    key: 'kamp_akademi',
    label: 'Kamp – akademi',
    sortOrder: 10,
    active: true,
    updatedAt: '2025-01-01T00:00:00.000Z'
  },
  {
    id: 43,
    userId: 'secret-user-uuid',
    dirty: false,
    kind: 'body_part',
    key: 'kne',
    label: 'Kne',
    sortOrder: 20,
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

  it('avviser ugyldige filer og ugyldige feltverdier', () => {
    expect(() => parseBackup('{"format":"nope"}')).toThrow();
    expect(() => parseBackup('ikke json')).toThrow();
    expect(() =>
      parseBackup(
        JSON.stringify({
          format: 'belast-backup',
          version: 4,
          sessions: [{ id: 's1', date: '2026-12-26', activity: 'kamp', rpe: 99 }],
          injuries: [],
          dailyEntries: []
        })
      )
    ).toThrow(/RPE/);
    expect(() =>
      parseBackup(
        JSON.stringify({
          format: 'belast-backup',
          version: 4,
          sessions: [],
          injuries: [],
          dailyEntries: [{ id: 'd1', date: '2026-12-26', sleepHours: 20, restDay: false }]
        })
      )
    ).toThrow(/søvnlengde/);
  });

  it('gir deterministiske id-er ved gjentatt import av eldre backup', () => {
    const legacyV3 = JSON.stringify({
      format: 'belast-backup',
      version: 3,
      entries: [
        {
          id: '2026-12-01',
          date: '2026-12-01',
          activities: ['trening_hana'],
          load: 7,
          durationMin: 90,
          pains: [{ bodyPart: 'kne', level: 3 }],
          updatedAt: '2026-12-01T20:00:00.000Z'
        }
      ]
    });
    const a = parseBackup(legacyV3);
    const b = parseBackup(legacyV3);
    expect(a.sessions[0].id).toBe(b.sessions[0].id);
    expect(a.injuries[0].id).toBe(b.injuries[0].id);
    expect(a.dailyEntries[0].id).toBe(b.dailyEntries[0].id);
  });
});

describe('buildCsv (v2)', () => {
  it('inkluderer egen Dag-rad, økt, skade, sRPE AU, søvntimer og bevarer daglig notat', () => {
    const withDailyNote: V2Data = {
      ...v2Data,
      dailyEntries: [{ ...v2Data.dailyEntries[0], note: 'Daglig notat' }]
    };
    const csv = buildCsv(withDailyNote, categories);
    expect(csv).toContain('sRPE (AU)');
    expect(csv).toContain('Søvn (timer)');
    expect(csv).toContain('"Dag"');
    expect(csv).toContain('"Daglig notat"');
    expect(csv).toContain('"God kamp"');
    expect(csv).toContain('"Økt"');
    expect(csv).toContain('"560"'); // 8 * 70
    expect(csv).toContain('"9"'); // sleepHours
    expect(csv).toContain('"Skade"');
    expect(csv).not.toContain('secret-user-uuid');
    expect(csv).not.toContain('@belast.app');
  });

  it('nøytraliserer formel-injeksjon i CSV-celler', () => {
    const risky: V2Data = {
      sessions: [
        {
          id: 's-eq',
          date: '2026-12-26',
          activity: 'kamp_akademi',
          rpe: 5,
          note: '=SUM(A1:A2)',
          updatedAt: '2026-12-26T12:00:00.000Z'
        }
      ],
      injuries: [],
      dailyEntries: []
    };
    const csv = buildCsv(risky, categories);
    expect(csv).toContain('"\'=SUM(A1:A2)"');
  });

  it('eksporterer kun datoer innenfor filtrert intervall', () => {
    const multi: V2Data = {
      sessions: [
        { id: 'old', date: '2026-11-01', activity: 'kamp_akademi', rpe: 6, durationMin: 60, updatedAt: '2026-11-01T10:00:00.000Z' },
        { id: 'mid', date: '2026-12-10', activity: 'kamp_akademi', rpe: 7, durationMin: 90, updatedAt: '2026-12-10T10:00:00.000Z' },
        { id: 'new', date: '2026-12-26', activity: 'kamp_akademi', rpe: 8, durationMin: 70, updatedAt: '2026-12-26T10:00:00.000Z' }
      ],
      injuries: [],
      dailyEntries: []
    };
    const filtered = filterV2DataByRange(multi, { from: '2026-12-01', to: '2026-12-20' });
    const csv = buildCsv(filtered, categories);
    expect(csv).toContain('"2026-12-10"');
    expect(csv).not.toContain('"2026-11-01"');
    expect(csv).not.toContain('"2026-12-26"');
  });
});

describe('date range helpers', () => {
  const now = new Date('2026-12-26T12:00:00');

  it('løser 7d, 30d, 90d, all og custom riktig', () => {
    expect(resolveDateRange('7d', {}, now)).toEqual({ from: '2026-12-20', to: '2026-12-26' });
    expect(resolveDateRange('30d', {}, now)).toEqual({ from: '2026-11-27', to: '2026-12-26' });
    expect(resolveDateRange('90d', {}, now)).toEqual({ from: '2026-09-28', to: '2026-12-26' });
    expect(resolveDateRange('all', {}, now)).toEqual({});
    expect(resolveDateRange('custom', { from: '2026-12-01', to: '2026-12-15' }, now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-15'
    });
  });

  it('validerer gyldig og omvendt datointervall', () => {
    expect(isValidDateRange({})).toBe(true);
    expect(isValidDateRange({ from: '2026-12-01', to: '2026-12-01' })).toBe(true);
    expect(isValidDateRange({ from: '2026-12-01', to: '2026-12-26' })).toBe(true);
    expect(isValidDateRange({ from: '2026-12-27', to: '2026-12-26' })).toBe(false);
  });

  it('filtrerer inkluderende og returnerer tomt ved ugyldig intervall', () => {
    const data: V2Data = {
      sessions: [
        { id: 'a', date: '2026-12-01', activity: 'kamp_akademi', rpe: 5, durationMin: 60, updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'b', date: '2026-12-10', activity: 'kamp_akademi', rpe: 7, durationMin: 60, updatedAt: '2026-12-10T10:00:00.000Z' },
        { id: 'c', date: '2026-12-20', activity: 'kamp_akademi', rpe: 8, durationMin: 60, updatedAt: '2026-12-20T10:00:00.000Z' }
      ],
      injuries: [
        { id: 'i-in', date: '2026-12-10', bodyPart: 'kne', pain: 4, updatedAt: '2026-12-10T12:00:00.000Z' },
        { id: 'i-out', date: '2026-12-25', bodyPart: 'kne', pain: 2, updatedAt: '2026-12-25T12:00:00.000Z' }
      ],
      dailyEntries: [
        { id: 'd-in', date: '2026-12-01', restDay: false, sleepScore: 7, updatedAt: '2026-12-01T20:00:00.000Z' },
        { id: 'd-out', date: '2026-11-30', restDay: true, sleepScore: 8, updatedAt: '2026-11-30T20:00:00.000Z' }
      ]
    };

    const filtered = filterV2DataByRange(data, { from: '2026-12-01', to: '2026-12-10' });
    expect(filtered.sessions.map((s) => s.id)).toEqual(['a', 'b']);
    expect(filtered.injuries.map((i) => i.id)).toEqual(['i-in']);
    expect(filtered.dailyEntries.map((d) => d.id)).toEqual(['d-in']);

    const invalid = filterV2DataByRange(data, { from: '2026-12-20', to: '2026-12-01' });
    expect(invalid).toEqual({ sessions: [], injuries: [], dailyEntries: [] });
  });
});

describe('computeShareMetrics & buildShareSummary', () => {
  const now = new Date('2026-12-26T12:00:00');

  it('beregner nøkkeltall inkl. hviledager og ACWR fra fullDataForAcwr', () => {
    const fullData: V2Data = {
      sessions: [
        // 4 foregående uker (dag 8–35 før 26. des) med 1000 AU totalt -> kronisk 250 AU/uke
        { id: 'c1', date: '2026-12-01', activity: 'kamp_akademi', rpe: 5, durationMin: 100, updatedAt: '2026-12-01T10:00:00.000Z' },
        { id: 'c2', date: '2026-12-10', activity: 'kamp_akademi', rpe: 5, durationMin: 100, updatedAt: '2026-12-10T10:00:00.000Z' },
        // Siste 7 dager: 300 AU -> ACWR = 300 / 250 = 1.2
        { id: 'a1', date: '2026-12-25', activity: 'kamp_akademi', rpe: 6, durationMin: 50, updatedAt: '2026-12-25T10:00:00.000Z' }
      ],
      injuries: [
        { id: 'inj1', date: '2026-12-25', bodyPart: 'kne', pain: 4, updatedAt: '2026-12-25T12:00:00.000Z' },
        { id: 'inj2', date: '2026-12-26', bodyPart: 'kne', pain: 6, updatedAt: '2026-12-26T12:00:00.000Z' }
      ],
      dailyEntries: [
        { id: 'd1', date: '2026-12-24', sleepScore: 8, sleepHours: 8, nutritionScore: 7, restDay: true, updatedAt: '2026-12-24T20:00:00.000Z' },
        { id: 'd2', date: '2026-12-25', sleepScore: 6, sleepHours: 7, nutritionScore: 9, restDay: false, updatedAt: '2026-12-25T20:00:00.000Z' }
      ]
    };

    const range = resolveDateRange('7d', {}, now);
    const filtered = filterV2DataByRange(fullData, range);
    const metrics = computeShareMetrics(filtered, categories, {
      range,
      preset: '7d',
      now,
      fullDataForAcwr: fullData
    });

    expect(metrics.sessionCount).toBe(1);
    expect(metrics.totalDurationMin).toBe(50);
    expect(metrics.totalLoadAU).toBe(300);
    expect(metrics.restDays).toBe(1);
    expect(metrics.avgSleepScore).toBe(7);
    expect(metrics.avgSleepHours).toBe(7.5);
    expect(metrics.avgNutritionScore).toBe(8);
    expect(metrics.injuryCount).toBe(2);
    expect(metrics.maxPain).toBe(6);
    expect(metrics.acwr.ratio).toBeCloseTo(1.2, 2);

    const summary = buildShareSummary(filtered, categories, {
      range,
      preset: '7d',
      now,
      fullDataForAcwr: fullData
    });
    expect(summary).toContain('Belast – treningsoversikt (siste 7 dager:');
    expect(summary).toContain('Økter: 1 (50 min) · Hviledager: 1');
    expect(summary).toContain('Belastning: 300 AU · Snitt RPE: 6,0/10');
    expect(summary).toContain('ACWR: 1,20 (Grønn sone (0,8–1,3))');
    expect(summary).toContain('Søvn: 7,0/10 · 7,5 t i snitt');
    expect(summary).toContain('Næring: 8,0/10');
    expect(summary).toContain('Smerte/skade: 2 registreringer (maks 6/10) – Kne (2)');
    expect(summary).not.toContain('secret-user-uuid');
    expect(summary).not.toContain('@belast.app');
  });

  it('håndterer 0 skader og formaterer tusentall med vanlig mellomrom', () => {
    const bigData: V2Data = {
      sessions: [
        { id: 's1', date: '2026-12-26', activity: 'kamp_akademi', rpe: 9, durationMin: 150, updatedAt: '2026-12-26T10:00:00.000Z' }
      ],
      injuries: [],
      dailyEntries: []
    };
    const summary = buildShareSummary(bigData, categories, { preset: 'all', now });
    expect(summary).toContain('Belastning: 1 350 AU');
    expect(summary).toContain('Smerte/skade: Ingen registrert');
  });

  it('gir tydelig melding når det ikke finnes data i valgt tidsrom', () => {
    const empty: V2Data = { sessions: [], injuries: [], dailyEntries: [] };
    const summary = buildShareSummary(empty, categories, {
      preset: 'custom',
      range: { from: '2026-12-01', to: '2026-12-05' },
      now
    });
    expect(summary).toContain('Ingen registreringer i valgt tidsrom.');
  });
});

describe('buildShareJson & buildShareFilename', () => {
  const now = new Date('2026-12-26T12:00:00');

  it('bygger sanert belast-share v1 uten userId, id eller dirty', () => {
    const json = buildShareJson(v2Data, categories, {
      preset: '30d',
      range: { from: '2026-11-27', to: '2026-12-26' },
      now
    });
    expect(json.format).toBe('belast-share');
    expect(json.version).toBe(1);
    expect(json.categories[0]).toEqual({
      kind: 'activity',
      key: 'kamp_akademi',
      label: 'Kamp – akademi',
      active: true
    });
    const raw = JSON.stringify(json);
    expect(raw).not.toContain('secret-user-uuid');
    expect(raw).not.toContain('"dirty"');
    expect(raw).not.toContain('"userId"');
    expect(json.sessions[0].activityLabel).toBe('Kamp – akademi');
    expect(json.sessions[0].loadAU).toBe(560);
    expect(json.injuries[0].bodyPartLabel).toBe('Kne');
    expect(json.summary).toContain('Belast – treningsoversikt');
  });

  it('genererer riktige filnavn for all, 30d og custom', () => {
    expect(buildShareFilename('csv', 'all', {}, now)).toBe('belast-2026-12-26.csv');
    expect(buildShareFilename('json', '30d', { from: '2026-11-27', to: '2026-12-26' }, now)).toBe(
      'belast-siste-30d-2026-12-26.json'
    );
    expect(buildShareFilename('csv', 'custom', { from: '2026-12-01', to: '2026-12-15' }, now)).toBe(
      'belast-2026-12-01-til-2026-12-15.csv'
    );
  });
});

describe('shareExport', () => {
  const originalShare = navigator.share;
  const originalCanShare = navigator.canShare;
  const originalClipboard = navigator.clipboard;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalAnchorClick = HTMLAnchorElement.prototype.click;

  afterEach(() => {
    Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: originalCanShare, configurable: true });
    Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    HTMLAnchorElement.prototype.click = originalAnchorClick;
    vi.restoreAllMocks();
  });

  const setupDownloadMocks = () => {
    const createUrl = vi.fn(() => 'blob:mock-url');
    const revokeUrl = vi.fn();
    const click = vi.fn();
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = revokeUrl;
    HTMLAnchorElement.prototype.click = click;
    return { createUrl, revokeUrl, click };
  };

  it('deler fil + tittel + sammendrag når canShare tillater det', async () => {
    const share = vi.fn(async () => {});
    const canShare = vi.fn(() => true);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });
    const { click } = setupDownloadMocks();

    const res = await shareExport({
      data: v2Data,
      categories,
      format: 'csv',
      preset: '30d',
      range: { from: '2026-11-27', to: '2026-12-26' }
    });

    expect(res).toEqual({ outcome: 'shared', includedSummary: true });
    expect(share).toHaveBeenCalledTimes(1);
    const payload = (share.mock.calls as unknown[][])[0][0] as ShareData;
    expect(payload.title).toBe('Belast – treningsdata');
    expect(payload.text).toContain('Belast – treningsoversikt');
    expect(payload.files).toHaveLength(1);
    expect(click).not.toHaveBeenCalled();
  });

  it('faller tilbake til kun fil + tittel når canShare avviser files + text', async () => {
    const share = vi.fn(async () => {});
    const canShare = vi.fn((data?: ShareData) => !data?.text);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });
    setupDownloadMocks();

    const res = await shareExport({
      data: v2Data,
      categories,
      format: 'json',
      preset: '30d',
      range: { from: '2026-11-27', to: '2026-12-26' }
    });

    expect(res).toEqual({ outcome: 'shared', includedSummary: false });
    const payload = (share.mock.calls as unknown[][])[0][0] as ShareData;
    expect(payload.text).toBeUndefined();
    expect(payload.files).toHaveLength(1);
  });

  it('returnerer cancelled ved AbortError uten nedlasting', async () => {
    const abortErr = Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    const share = vi.fn(async () => {
      throw abortErr;
    });
    const canShare = vi.fn(() => true);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });
    const { click } = setupDownloadMocks();

    const res = await shareExport({
      data: v2Data,
      categories,
      format: 'csv',
      preset: 'all',
      range: {}
    });

    expect(res).toEqual({ outcome: 'cancelled' });
    expect(click).not.toHaveBeenCalled();
  });

  it('faller tilbake til nedlasting når navigator.share mangler', async () => {
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
    const { createUrl, revokeUrl, click } = setupDownloadMocks();

    const res = await shareExport({
      data: v2Data,
      categories,
      format: 'csv',
      preset: 'all',
      range: {}
    });

    expect(res).toEqual({ outcome: 'downloaded', fallback: false });
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledTimes(1);
  });

  it('deler tekst via navigator.share eller kopierer til utklippstavle som fallback', async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });

    const shared = await shareExport({
      data: v2Data,
      categories,
      format: 'text',
      preset: 'all',
      range: {}
    });
    expect(shared).toEqual({ outcome: 'shared', includedSummary: true });
    expect(share).toHaveBeenCalledTimes(1);

    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    const copied = await shareExport({
      data: v2Data,
      categories,
      format: 'text',
      preset: 'all',
      range: {}
    });
    expect(copied).toEqual({ outcome: 'copied', includedSummary: true });
    expect(writeText).toHaveBeenCalledTimes(1);
  });
});

describe('usernameToEmail', () => {
  it('trimmer, gjør små bokstaver og legger til @belast.app', () => {
    expect(usernameToEmail('  MyUser ')).toBe('myuser@belast.app');
  });
});

function readZipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const files = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    expect(method).toBe(0); // STORE
    const flags = view.getUint16(offset + 6, true);
    expect(flags & 0x0800).toBe(0x0800); // UTF-8 flag
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = decoder.decode(bytes.subarray(dataStart, dataStart + compSize));
    files.set(name, data);
    offset = dataStart + compSize;
  }
  return files;
}

describe('UTF-8 & Norwegian characters (æ, ø, å)', () => {
  it('buildCsv bruker eksplisitt UTF-8 BOM, CRLF og bevarer æøå ÆØÅ', () => {
    const data: V2Data = {
      sessions: [
        {
          id: 's-no',
          date: '2026-12-26',
          activity: 'kamp_akademi',
          rpe: 7,
          durationMin: 60,
          note: 'Søndag morgen på banen – æøå ÆØÅ',
          updatedAt: '2026-12-26T12:00:00.000Z'
        }
      ],
      injuries: [],
      dailyEntries: []
    };
    const csv = buildCsv(data, categories);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('\r\n');
    expect(csv).toContain('Søndag morgen på banen – æøå ÆØÅ');
    const encoded = new TextEncoder().encode(csv);
    expect(Array.from(encoded.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('buildFullXlsx lager gyldig 4-arks .xlsx med æøå ÆØÅ, escaped XML og ingen kontolekkasje', () => {
    const noCategories: Category[] = [
      ...categories,
      {
        id: 44,
        userId: 'secret-user-uuid',
        dirty: true,
        kind: 'body_part',
        key: 'lar',
        label: 'Lår',
        sortOrder: 30,
        active: true,
        updatedAt: '2025-01-01T00:00:00.000Z'
      }
    ];
    const data: V2Data = {
      sessions: [
        {
          id: 's1',
          date: '2026-12-26', // lørdag
          activity: 'kamp_akademi',
          rpe: 8,
          durationMin: 90,
          note: 'Økt på lørdag – æøå ÆØÅ & <tag>',
          updatedAt: '2026-12-26T12:00:00.000Z'
        }
      ],
      injuries: [
        {
          id: 'i1',
          date: '2026-12-26',
          bodyPart: 'lar',
          pain: 4,
          note: 'Sårhet i venstre lår',
          updatedAt: '2026-12-26T13:00:00.000Z'
        }
      ],
      dailyEntries: [
        {
          id: 'd1',
          date: '2026-12-25',
          sleepScore: 9,
          sleepHours: 8,
          nutritionScore: 8,
          restDay: true,
          note: 'Rolig hviledag før kamp',
          updatedAt: '2026-12-25T20:00:00.000Z'
        }
      ]
    };

    const bytes = buildFullXlsx(data, noCategories, {
      preset: '7d',
      range: { from: '2026-12-20', to: '2026-12-26' },
      now: new Date('2026-12-26T12:00:00')
    });

    // ZIP magic bytes: PK\x03\x04
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const files = readZipEntries(bytes);
    expect(files.has('[Content_Types].xml')).toBe(true);
    expect(files.has('xl/workbook.xml')).toBe(true);
    expect(files.has('xl/styles.xml')).toBe(true);
    expect(files.has('xl/sharedStrings.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet1.xml')).toBe(true);
    expect(files.has('xl/worksheets/sheet4.xml')).toBe(true);

    const workbook = files.get('xl/workbook.xml')!;
    expect(workbook).toContain('name="Økter"');
    expect(workbook).toContain('name="Dagslogg"');
    expect(workbook).toContain('name="Skader"');
    expect(workbook).toContain('name="Sammendrag"');

    const shared = files.get('xl/sharedStrings.xml')!;
    expect(shared).toContain('Søvn (1-10)');
    expect(shared).toContain('Næring (1-10)');
    expect(shared).toContain('Lår');
    expect(shared).toContain('lørdag');
    expect(shared).toContain('Økt på lørdag – æøå ÆØÅ &amp; &lt;tag&gt;');
    expect(shared).toContain('Sårhet i venstre lår');
    expect(shared).toContain('Rolig hviledag før kamp');
    expect(shared).not.toContain('secret-user-uuid');
    expect(shared).not.toContain('@belast.app');
  });

  it('buildSimplifiedXlsx lager 1-arks Loggtabell med 1 rad per dag og Hvile på hviledag', () => {
    const now = new Date('2026-12-26T12:00:00');
    const data: V2Data = {
      sessions: [
        {
          id: 's1',
          date: '2026-12-26',
          activity: 'kamp_akademi',
          rpe: 8,
          durationMin: 90,
          updatedAt: '2026-12-26T12:00:00.000Z'
        }
      ],
      injuries: [],
      dailyEntries: [
        {
          id: 'd1',
          date: '2026-12-25',
          sleepScore: 8,
          sleepHours: 9,
          nutritionScore: 7,
          restDay: true,
          updatedAt: '2026-12-25T20:00:00.000Z'
        }
      ]
    };

    const bytes = buildSimplifiedXlsx(data, { from: '2026-12-20', to: '2026-12-26' }, now);
    const files = readZipEntries(bytes);
    expect(files.get('xl/workbook.xml')).toContain('name="Loggtabell"');
    const sheet1 = files.get('xl/worksheets/sheet1.xml')!;
    // 1 header + 7 days = 8 rows
    expect((sheet1.match(/<row r="/g) ?? []).length).toBe(8);
    const shared = files.get('xl/sharedStrings.xml')!;
    expect(shared).toContain('Søvn (1-10)');
    expect(shared).toContain('Næring (1-10)');
    expect(shared).toContain('Hvile');
    expect(shared).toContain('søn');
  });

  it('buildShareFilename og shareExport støtter full/forenklet .xlsx og JSON charset=utf-8', async () => {
    const now = new Date('2026-12-26T12:00:00');
    expect(
      buildShareFilename('xlsx', '30d', { from: '2026-11-27', to: '2026-12-26' }, now, 'full')
    ).toBe('belast-siste-30d-2026-12-26.xlsx');
    expect(
      buildShareFilename('xlsx', '30d', { from: '2026-11-27', to: '2026-12-26' }, now, 'simplified')
    ).toBe('belast-forenklet-siste-30d-2026-12-26.xlsx');

    const origShare = navigator.share;
    const origCanShare = navigator.canShare;
    try {
      const share = vi.fn(async () => {});
      const canShare = vi.fn(() => true);
      Object.defineProperty(navigator, 'share', { value: share, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: canShare, configurable: true });

      const xlsxRes = await shareExport({
        data: v2Data,
        categories,
        mode: 'simplified',
        format: 'xlsx',
        preset: '7d',
        range: { from: '2026-12-20', to: '2026-12-26' },
        now
      });
      expect(xlsxRes).toEqual({ outcome: 'shared', includedSummary: true });
      const xlsxFile = ((share.mock.calls as unknown[][])[0][0] as ShareData).files![0];
      expect(xlsxFile.name).toBe('belast-forenklet-siste-7d-2026-12-26.xlsx');
      expect(xlsxFile.type).toBe(XLSX_MIME_TYPE);

      const jsonRes = await shareExport({
        data: v2Data,
        categories,
        mode: 'full',
        format: 'json',
        preset: 'all',
        range: {},
        now
      });
      expect(jsonRes).toEqual({ outcome: 'shared', includedSummary: true });
      const jsonFile = ((share.mock.calls as unknown[][])[1][0] as ShareData).files![0];
      expect(jsonFile.name).toBe('belast-2026-12-26.json');
      expect(jsonFile.type).toBe('application/json;charset=utf-8');
    } finally {
      Object.defineProperty(navigator, 'share', { value: origShare, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: origCanShare, configurable: true });
    }
  });
});
