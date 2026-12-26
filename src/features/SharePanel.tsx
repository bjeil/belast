import { useMemo, useState } from 'react';
import { addDays, startOfDay } from 'date-fns';
import type { Category, V2Data } from '../lib/types';
import { toISODate, todayISO } from '../lib/dates';
import {
  buildShareSummary,
  canUseWebShareFiles,
  canUseWebShareText,
  filterV2DataByRange,
  hasAnyExportData,
  isValidDateRange,
  resolveDateRange,
  shareExport,
  type ExportRangePreset,
  type ShareFormat
} from '../lib/export';
import { Card, CardTitle } from '../components/ui';

interface SharePanelProps {
  data: V2Data;
  categories: Category[];
  onFlash: (msg: string) => void;
}

const PRESETS: { id: ExportRangePreset; label: string }[] = [
  { id: '7d', label: '7 dager' },
  { id: '30d', label: '30 dager' },
  { id: '90d', label: '90 dager' },
  { id: 'all', label: 'Alle' },
  { id: 'custom', label: 'Egendefinert' }
];

const FORMATS: { id: ShareFormat; label: string }[] = [
  { id: 'csv', label: 'CSV (tabell)' },
  { id: 'json', label: 'JSON (rådata)' },
  { id: 'text', label: 'Kun tekst' }
];

export default function SharePanel({ data, categories, onFlash }: SharePanelProps) {
  const [preset, setPreset] = useState<ExportRangePreset>('30d');
  const [customFrom, setCustomFrom] = useState(() => toISODate(addDays(startOfDay(new Date()), -29)));
  const [customTo, setCustomTo] = useState(() => todayISO());
  const [format, setFormat] = useState<ShareFormat>('csv');
  const [confirmPrivacy, setConfirmPrivacy] = useState(false);
  const [busy, setBusy] = useState(false);

  const range = useMemo(
    () => resolveDateRange(preset, { from: customFrom, to: customTo }),
    [preset, customFrom, customTo]
  );
  const validRange = useMemo(() => isValidDateRange(range), [range]);
  const filtered = useMemo(
    () =>
      validRange
        ? filterV2DataByRange(data, range)
        : { sessions: [], injuries: [], dailyEntries: [] },
    [data, range, validRange]
  );
  const hasData = hasAnyExportData(filtered);
  const summary = useMemo(
    () =>
      buildShareSummary(filtered, categories, {
        range,
        preset,
        fullDataForAcwr: data
      }),
    [filtered, categories, range, preset, data]
  );

  const supportsShare = useMemo(
    () =>
      format === 'text'
        ? canUseWebShareText()
        : canUseWebShareFiles(format === 'csv' ? 'text/csv' : 'application/json'),
    [format]
  );

  const changePreset = (next: ExportRangePreset) => {
    setPreset(next);
    setConfirmPrivacy(false);
  };

  const changeCustomFrom = (value: string) => {
    setCustomFrom(value);
    setConfirmPrivacy(false);
  };

  const changeCustomTo = (value: string) => {
    setCustomTo(value);
    setConfirmPrivacy(false);
  };

  const changeFormat = (next: ShareFormat) => {
    setFormat(next);
    setConfirmPrivacy(false);
  };

  const executeShare = async (forceDownload: boolean) => {
    if (!validRange || !hasData || busy) return;
    setBusy(true);
    try {
      const result = await shareExport({
        data: filtered,
        fullData: data,
        categories,
        format,
        preset,
        range,
        forceDownload
      });

      if (result.outcome === 'shared') {
        onFlash(
          result.includedSummary
            ? 'Delt ✔'
            : 'Fil delt ✔ (sammendrag kan kopieres med «Kun tekst»)'
        );
        setConfirmPrivacy(false);
      } else if (result.outcome === 'downloaded') {
        onFlash(
          result.fallback
            ? 'Delingsmeny støttet ikke filen — lastet ned i stedet ✔'
            : 'Fil lastet ned ✔'
        );
        setConfirmPrivacy(false);
      } else if (result.outcome === 'copied') {
        onFlash('Sammendrag kopiert til utklippstavle ✔');
        setConfirmPrivacy(false);
      } else if (result.outcome === 'cancelled') {
        onFlash('Deling avbrutt');
      } else {
        onFlash('Deling er ikke støttet i denne nettleseren');
      }
    } catch (e) {
      onFlash(e instanceof Error ? e.message : 'Deling feilet');
    } finally {
      setBusy(false);
    }
  };

  const primaryActionLabel = supportsShare
    ? '📤 Del via delingsmeny'
    : format === 'text'
      ? '📋 Kopier sammendrag'
      : `⬇️ Last ned ${format.toUpperCase()} for deling`;

  const confirmActionLabel = supportsShare
    ? 'Bekreft og del'
    : format === 'text'
      ? 'Bekreft og kopier'
      : `Bekreft og last ned ${format.toUpperCase()}`;

  const chipClass = (active: boolean) =>
    active
      ? 'chip border-app-gold bg-app-gold/20 text-app-gold'
      : 'chip border-app-border/20 text-app-text/75 hover:bg-app-hover/10';

  return (
    <Card>
      <CardTitle>Del med trener / fysioterapeut</CardTitle>

      <div className="space-y-4">
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-app-text/60">
            Tidsrom
          </p>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => changePreset(p.id)}
                className={chipClass(preset === p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {preset === 'custom' && (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="share-from"
                className="mb-1 block text-xs font-semibold uppercase tracking-wider text-app-text/60"
              >
                Fra dato
              </label>
              <input
                id="share-from"
                type="date"
                value={customFrom}
                onChange={(e) => changeCustomFrom(e.target.value)}
                className="input-field px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="share-to"
                className="mb-1 block text-xs font-semibold uppercase tracking-wider text-app-text/60"
              >
                Til dato
              </label>
              <input
                id="share-to"
                type="date"
                value={customTo}
                onChange={(e) => changeCustomTo(e.target.value)}
                className="input-field px-3 py-2 text-sm"
              />
            </div>
            {!validRange && (
              <p className="col-span-2 text-xs text-app-pain-soft">
                «Fra dato» kan ikke være etter «Til dato».
              </p>
            )}
          </div>
        )}

        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-app-text/60">
            Format
          </p>
          <div className="flex flex-wrap gap-2">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => changeFormat(f.id)}
                className={chipClass(format === f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-app-border/15 bg-app-surface-deep/70 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-app-gold">
              Forhåndsvisning av sammendrag
            </span>
            <span className="text-[11px] text-app-text/55">
              {filtered.sessions.length} økter · {filtered.dailyEntries.length} dager ·{' '}
              {filtered.injuries.length} skader
            </span>
          </div>
          <pre className="mt-1.5 whitespace-pre-wrap font-sans text-xs leading-relaxed text-app-text/85">
            {summary}
          </pre>
        </div>

        <p className="text-xs text-app-text/65">
          Deler kun treningsdata for valgt periode (økter, belastning, søvn, næring, smerte og
          notater) — <strong>aldri navn, e-post eller kontoinformasjon</strong>.
        </p>

        {!confirmPrivacy ? (
          <button
            type="button"
            onClick={() => setConfirmPrivacy(true)}
            disabled={!validRange || !hasData || busy}
            className="btn-primary w-full"
          >
            {primaryActionLabel}
          </button>
        ) : (
          <div className="space-y-2.5 rounded-xl border border-amber-400/40 bg-app-surface-deep/80 p-3">
            <p className="text-xs font-semibold text-amber-500 dark:text-amber-400">
              ⚠️ Personvernpåminnelse før deling
            </p>
            <p className="text-xs leading-relaxed text-app-text/75">
              CSV-, JSON- og sammendragsdata inneholder person- og helseopplysninger
              (treningsbelastning, søvn, næring, smerte/skader og egne notater). Ingen navn eller
              kontoinformasjon legges til automatisk — sjekk likevel notatfeltene dine hvis du vil
              dele anonymt. Del kun med mottakere du stoler på (f.eks. trener eller fysioterapeut).
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  void executeShare(false);
                }}
                disabled={busy}
                className="btn-primary w-full"
              >
                {confirmActionLabel}
              </button>
              {supportsShare && format !== 'text' && (
                <button
                  type="button"
                  onClick={() => {
                    void executeShare(true);
                  }}
                  disabled={busy}
                  className="btn-ghost w-full"
                >
                  ⬇️ Last ned {format.toUpperCase()}-fil i stedet
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirmPrivacy(false)}
                disabled={busy}
                className="btn-ghost w-full"
              >
                Avbryt
              </button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
