import { useMemo, useState } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { Category, SessionEntry } from '../lib/types';
import { categoryLabel } from '../lib/categories';
import {
  ACWR_AU_ZONE_LABELS,
  rpeByActivitySeries,
  type RagStatus,
  type ReadinessSummary,
  type WeeklyLoadACWRPoint
} from '../lib/stats';
import { READINESS_CONFIG } from '../lib/readinessConfig';
import { formatDayShort } from '../lib/dates';
import { chartTooltipStyle, useChartTheme } from '../lib/theme';
import { Card, CardTitle } from './ui';

function ragDotClass(status: RagStatus): string {
  switch (status) {
    case 'green':
      return 'bg-emerald-500 dark:bg-emerald-400';
    case 'amber':
      return 'bg-amber-500 dark:bg-amber-400';
    case 'red':
      return 'bg-app-pain-soft';
    case 'low':
      return 'bg-sky-500 dark:bg-sky-400';
    default:
      return 'bg-app-text/30';
  }
}

function ragBorderClass(status: RagStatus): string {
  switch (status) {
    case 'green':
      return 'border-emerald-500/30 bg-emerald-500/10';
    case 'amber':
      return 'border-amber-500/35 bg-amber-500/10';
    case 'red':
      return 'border-app-pain-soft/40 bg-app-pain-soft/15';
    case 'low':
      return 'border-sky-500/30 bg-sky-500/10';
    default:
      return 'border-app-border/15 bg-app-surface-deep/40';
  }
}

function ragTextClass(status: RagStatus): string {
  switch (status) {
    case 'green':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'amber':
      return 'text-amber-600 dark:text-amber-400';
    case 'red':
      return 'text-app-pain-soft';
    case 'low':
      return 'text-sky-600 dark:text-sky-400';
    default:
      return 'text-app-text/60';
  }
}

/** A. Beredskap og restitusjon – kompakt RAG-stripe + Nivå 1 / Nivå 2-anbefaling. */
export function ReadinessStrip({ readiness }: { readiness: ReadinessSummary }) {
  const [showGuide, setShowGuide] = useState(false);

  const bannerStyle =
    readiness.call === 'recover'
      ? 'border-app-pain-soft/50 bg-app-pain-soft/15'
      : readiness.call === 'modify'
        ? 'border-amber-500/45 bg-amber-500/10'
        : readiness.call === 'push'
          ? 'border-sky-500/40 bg-sky-500/10'
          : 'border-emerald-500/40 bg-emerald-500/10';

  const badgeStyle =
    readiness.call === 'recover'
      ? 'bg-app-pain-soft text-white'
      : readiness.call === 'modify'
        ? 'bg-amber-500 text-slate-950'
        : readiness.call === 'push'
          ? 'bg-sky-500 text-slate-950'
          : 'bg-emerald-500 text-slate-950';

  const flags = [
    { key: 'sleep', title: 'Søvn', flag: readiness.sleep },
    { key: 'nutrition', title: 'Næring', flag: readiness.nutrition },
    { key: 'pain', title: 'Smerte', flag: readiness.pain },
    { key: 'acwr', title: 'ACWR', flag: readiness.acwr }
  ];

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <CardTitle className="mb-0">Beredskap og restitusjon</CardTitle>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${badgeStyle}`}>
          Nivå {readiness.level}
        </span>
      </div>

      <div className={`rounded-xl border p-3 ${bannerStyle}`}>
        <p className="font-display text-sm uppercase tracking-wide text-app-text">
          {readiness.headline}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-app-text/80">
          {readiness.advice}
        </p>
        {readiness.reasons.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] font-medium text-app-text/85">
            {readiness.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {flags.map(({ key, title, flag }) => (
          <div
            key={key}
            className={`rounded-xl border px-2.5 py-2 ${ragBorderClass(flag.status)}`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-app-text/60">
                {title}
              </span>
              <span
                className={`h-2.5 w-2.5 rounded-full ${ragDotClass(flag.status)}`}
                aria-hidden="true"
              />
            </div>
            <p className={`mt-0.5 font-display text-base leading-tight ${ragTextClass(flag.status)}`}>
              {flag.valueLabel}
            </p>
            <p className="mt-0.5 truncate text-[10px] text-app-text/60" title={flag.detail}>
              {flag.detail}
            </p>
          </div>
        ))}
      </div>

      <div className="no-print">
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          aria-expanded={showGuide}
          className="text-[11px] font-medium text-app-text/60 underline decoration-dotted underline-offset-2 hover:text-app-gold"
        >
          {showGuide ? 'Skjul forklaring' : 'Hvordan beregnes dette?'}
        </button>
        {showGuide && (
          <div className="mt-2 space-y-1.5 rounded-xl border border-app-border/15 bg-app-surface-deep/60 p-3 text-[11px] leading-relaxed text-app-text/75">
            <p>
              <strong>Søvn (7 d snitt):</strong> Grønn ≥ {READINESS_CONFIG.sleep.greenMin}/10 og ≥{' '}
              {READINESS_CONFIG.sleepHours.greenMin} t. Gul {READINESS_CONFIG.sleep.amberMin}–6,9 eller{' '}
              {READINESS_CONFIG.sleepHours.amberMin}–7,9 t. Rød &lt; {READINESS_CONFIG.sleep.amberMin}/10 eller &lt;{' '}
              {READINESS_CONFIG.sleepHours.amberMin} t.
            </p>
            <p>
              <strong>Næring (7 d snitt):</strong> Grønn ≥ {READINESS_CONFIG.nutrition.greenMin}/10 ·
              Gul {READINESS_CONFIG.nutrition.amberMin}–6,9 · Rød &lt; {READINESS_CONFIG.nutrition.amberMin}.
            </p>
            <p>
              <strong>Smerte (siste 7 d):</strong> Gul ved 1–{READINESS_CONFIG.pain.redMin - 1}/10.
              Nivå 2 utløses ved ≥ {READINESS_CONFIG.pain.level2Min}/10 eller smerte på ≥ 2 dager.
              Rød ved ≥ {READINESS_CONFIG.pain.redMin}/10.
            </p>
            <p>
              <strong>ACWR (rullerende 7 d vs 28 d):</strong> Grønn {READINESS_CONFIG.acwr.lowMax}–
              {READINESS_CONFIG.acwr.sweetMax} · Gul &gt; {READINESS_CONFIG.acwr.sweetMax}–
              {READINESS_CONFIG.acwr.redMin} · Rød ≥ {READINESS_CONFIG.acwr.redMin}. Krever minst{' '}
              {READINESS_CONFIG.acwr.minHistoryDays} dagers historikk.
            </p>
          </div>
        )}
      </div>
    </Card>
  );
}

/** B. Ukentlig belastning (sRPE AU) mot 4-ukers kronisk snitt med skyggelagte ACWR-bånd. */
export function WeeklyLoadACWRChart({
  data,
  title = 'Ukentlig belastning og ACWR',
  rollingAcwr
}: {
  data: WeeklyLoadACWRPoint[];
  title?: string;
  /** Hvis oppgitt vises rullerende 7d/28d ACWR i overskriften for konsistens med Beredskap. */
  rollingAcwr?: number | null;
}) {
  const ct = useChartTheme();

  const { yMax, yTicks, chartData } = useMemo(() => {
    const rawMax = Math.max(
      500,
      ...data.map((w) => Math.max(w.weeklyLoadAU, (w.chronicLoadAU ?? 0) * 1.8))
    );
    const step = rawMax <= 1000 ? 200 : rawMax <= 3000 ? 500 : 1000;
    const max = Math.ceil(rawMax / step) * step;
    const ticks: number[] = [];
    for (let v = 0; v <= max; v += step) ticks.push(v);

    const mapped = data.map((w) => ({
      ...w,
      label: w.isCurrentWeek ? `${formatDayShort(w.weekStart)}*` : formatDayShort(w.weekStart),
      bandRed:
        w.chronicLoadAU != null
          ? Math.max(0, max - (w.bandLow + w.bandSweet + w.bandAmber))
          : 0
    }));
    return { yMax: max, yTicks: ticks, chartData: mapped };
  }, [data]);

  const lastCompleted =
    data.length >= 2 && data[data.length - 1]?.isCurrentWeek
      ? data[data.length - 2]
      : data[data.length - 1];
  const headerAcwr = rollingAcwr !== undefined ? rollingAcwr : lastCompleted?.acwr ?? null;
  const headerLabel = rollingAcwr !== undefined ? 'ACWR (7 d)' : 'Siste fullførte uke';
  const hasAnyLoad = data.some((w) => w.weeklyLoadAU > 0);
  const tooltipStyle = useMemo(() => chartTooltipStyle(ct), [ct]);

  return (
    <Card>
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <CardTitle className="mb-0">{title}</CardTitle>
        {headerAcwr != null && (
          <span className="text-xs font-semibold text-app-text/75">
            {headerLabel}: <strong className="text-app-gold">{headerAcwr.toFixed(2)}</strong>
          </span>
        )}
      </div>

      {!hasAnyLoad ? (
        <p className="text-sm text-app-text/60">
          Registrer økter med både RPE og varighet (min) for å se ukentlig sRPE-belastning og ACWR.
        </p>
      ) : (
        <>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} vertical={false} />
                <XAxis dataKey="label" tick={{ fill: ct.tick, fontSize: 10 }} minTickGap={16} />
                <YAxis domain={[0, yMax]} ticks={yTicks} tick={{ fill: ct.tick, fontSize: 10 }} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={(l) =>
                    String(l).endsWith('*')
                      ? `Uke fra ${String(l).slice(0, -1)} (pågående uke)`
                      : `Uke fra ${l}`
                  }
                  formatter={(v: number, name: string, item: { payload?: WeeklyLoadACWRPoint }) => {
                    if (
                      name === 'bandLow' ||
                      name === 'bandSweet' ||
                      name === 'bandAmber' ||
                      name === 'bandRed'
                    ) {
                      return [null, null];
                    }
                    if (name === 'Ukebelastning') {
                      const ongoing = item.payload?.isCurrentWeek ? ' · pågående uke' : '';
                      const acwrTxt =
                        item.payload?.acwr != null
                          ? ` (ACWR ${item.payload.acwr.toFixed(2)} · ${ACWR_AU_ZONE_LABELS[item.payload.zone]}${ongoing})`
                          : ongoing
                            ? ` (${ongoing.slice(3)})`
                            : '';
                      return [`${v} AU${acwrTxt}`, 'Uke'];
                    }
                    if (name === '4-ukers snitt') {
                      return [`${v} AU`, '4-ukers snitt'];
                    }
                    return [v, name];
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="bandLow"
                  stackId="acwrBand"
                  stroke="none"
                  fill="transparent"
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                />
                <Area
                  type="monotone"
                  dataKey="bandSweet"
                  stackId="acwrBand"
                  stroke="none"
                  fill="#10b981"
                  fillOpacity={0.30}
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                />
                <Area
                  type="monotone"
                  dataKey="bandAmber"
                  stackId="acwrBand"
                  stroke="none"
                  fill="#f59e0b"
                  fillOpacity={0.30}
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                />
                <Area
                  type="monotone"
                  dataKey="bandRed"
                  stackId="acwrBand"
                  stroke="none"
                  fill="#ef4444"
                  fillOpacity={0.24}
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                />
                <Bar
                  dataKey="weeklyLoadAU"
                  barSize={data.length > 10 ? 10 : 14}
                  radius={[4, 4, 0, 0]}
                  name="Ukebelastning"
                >
                  {chartData.map((entry) => (
                    <Cell
                      key={entry.weekStart}
                      fill={ct.loadMid}
                      fillOpacity={entry.isCurrentWeek ? 0.4 : 0.85}
                      stroke={ct.gold}
                      strokeWidth={entry.isCurrentWeek ? 1.5 : 1}
                      strokeDasharray={entry.isCurrentWeek ? '3 2' : undefined}
                    />
                  ))}
                </Bar>
                <Line
                  type="monotone"
                  dataKey="chronicLoadAU"
                  stroke={ct.gold}
                  strokeWidth={2}
                  strokeDasharray="5 3"
                  dot={false}
                  connectNulls
                  name="4-ukers snitt"
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-app-text/60">
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500/50" />
              0,8–1,3 grønn sone
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-500/50" />
              1,3–1,5 gul advarsel
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-sm bg-red-500/45" />
              ≥1,5 rød sone
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block h-0.5 w-3 bg-app-gold" />
              4-ukers snitt
            </span>
            <span className="flex items-center gap-1">* pågående uke</span>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-app-text/55">
            AU = sum av øktenes sRPE (RPE × min). ACWR er en sammenligning mot eget snitt, ikke en
            skadeprediktor – over 1,3 bør man holde igjen på ekstra egenvolum og prioritere restitusjon.
          </p>
        </>
      )}
    </Card>
  );
}

/** C. Økt-RPE-trend etter økttype («skjult tretthet»-sjekk). */
export function RpeByTypeChart({
  sessions,
  categories,
  days = 60,
  title = 'RPE-trend per økttype'
}: {
  sessions: SessionEntry[];
  categories: Category[];
  days?: number | 'all';
  title?: string;
}) {
  const ct = useChartTheme();
  const [selectedType, setSelectedType] = useState<string>('all');
  const tooltipStyle = useMemo(() => chartTooltipStyle(ct), [ct]);

  const availableTypes = useMemo(() => {
    const counts = new Map<string, number>();
    const allPoints = rpeByActivitySeries(sessions, 'all', days);
    for (const p of allPoints) {
      counts.set(p.activity, (counts.get(p.activity) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => ({
        key,
        label: categoryLabel(categories, 'activity', key).label,
        count
      }));
  }, [sessions, categories, days]);

  const series = useMemo(
    () =>
      rpeByActivitySeries(sessions, selectedType, days).map((p) => ({
        ...p,
        label: formatDayShort(p.date)
      })),
    [sessions, selectedType, days]
  );

  const avgRpe = useMemo(() => {
    if (series.length === 0) return null;
    return series.reduce((s, p) => s + p.rpe, 0) / series.length;
  }, [series]);

  return (
    <Card>
      <div className="mb-2 flex items-center justify-between gap-2">
        <CardTitle className="mb-0">{title}</CardTitle>
        {avgRpe !== null && (
          <span className="text-xs text-app-text/65">
            Snitt: <strong className="text-app-gold">{avgRpe.toFixed(1)}</strong>
          </span>
        )}
      </div>

      {availableTypes.length > 0 && (
        <div className="no-print mb-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedType('all')}
            aria-pressed={selectedType === 'all'}
            className={`chip px-2.5 py-1 text-xs ${
              selectedType === 'all'
                ? 'border-app-gold bg-app-gold/20 text-app-gold'
                : 'border-app-border/20 text-app-text/70'
            }`}
          >
            Alle
          </button>
          {availableTypes.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setSelectedType(t.key)}
              aria-pressed={selectedType === t.key}
              className={`chip px-2.5 py-1 text-xs ${
                selectedType === t.key
                  ? 'border-app-gold bg-app-gold/20 text-app-gold'
                  : 'border-app-border/20 text-app-text/70'
              }`}
            >
              {t.label} ({t.count})
            </button>
          ))}
        </div>
      )}

      {series.length === 0 ? (
        <p className="text-sm text-app-text/60">
          {days === 'all'
            ? 'Ingen registrerte økter ennå.'
            : `Ingen registrerte økter siste ${days} dager.`}
        </p>
      ) : (
        <div className="h-44 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} vertical={false} />
              <XAxis dataKey="label" tick={{ fill: ct.tick, fontSize: 10 }} minTickGap={20} />
              <YAxis domain={[1, 10]} ticks={[2, 4, 6, 8, 10]} tick={{ fill: ct.tick, fontSize: 10 }} />
              {avgRpe !== null && (
                <ReferenceLine
                  y={avgRpe}
                  stroke={ct.tick}
                  strokeOpacity={0.35}
                  strokeDasharray="4 4"
                />
              )}
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(
                  v: number,
                  _name: string,
                  item: { payload?: { activity: string; durationMin: number; loadAU: number; note?: string } }
                ) => {
                  const p = item.payload;
                  const actLabel = p ? categoryLabel(categories, 'activity', p.activity).label : '';
                  const durTxt = p && p.durationMin > 0 ? ` · ${p.durationMin} min (${p.loadAU} AU)` : '';
                  const noteTxt = p?.note ? ` – ${p.note}` : '';
                  return [`RPE ${v}/10${durTxt}${noteTxt}`, actLabel || 'Økt'];
                }}
              />
              <Line
                type="monotone"
                dataKey="rpe"
                stroke={ct.gold}
                strokeWidth={2}
                dot={{ r: 3, fill: ct.gold }}
                activeDot={{ r: 5 }}
                name="RPE"
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      <p className="mt-1.5 text-[11px] leading-relaxed text-app-text/55">
        RPE-hopp på en vanlig rutineøkt kan tyde på manglende restitusjon. Lavere RPE ved samme mengde
        tyder på god fremgang.
      </p>
    </Card>
  );
}
