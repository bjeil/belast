import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { Category, StatsWindow, V2Data } from '../lib/types';
import { categoryLabel, getAllCategories } from '../lib/categories';
import { getAllV2Data } from '../lib/db';
import {
  ACWR_AU_ZONE_LABELS,
  activityRpeSummaries,
  avgScore,
  computeMonotonyAndStrain,
  computeReadiness,
  dailyStats30Series,
  formatDurationHM,
  hoursTrainedLast7Days,
  injuryTrendsByBodyPart,
  logTableRows,
  painByBodyPart,
  weeklyLoadACWRSeries,
  type LogTableRow
} from '../lib/stats';
import { getCompleteDates } from '../lib/completeness';
import { READINESS_CONFIG } from '../lib/readinessConfig';
import {
  currentStreak,
  formatDayLong,
  formatDayShort,
  longestStreak,
  todayISO
} from '../lib/dates';
import { chartTooltipStyle, useChartTheme } from '../lib/theme';
import { Card, CardTitle, EmptyState, SectionHeading, StatCard, scoreBoxClass } from '../components/ui';
import { ReadinessStrip, RpeByTypeChart, WeeklyLoadACWRChart } from '../components/GoldilocksCharts';

const WINDOW_OPTIONS: { id: Exclude<StatsWindow, 7>; label: string; shortLabel: string }[] = [
  { id: 30, label: '30 dager', shortLabel: '30 d' },
  { id: 90, label: '90 dager', shortLabel: '90 d' },
  { id: 'all', label: 'Alle', shortLabel: 'Alle' }
];

export default function Stats({
  refreshKey = 0,
  onOpenShare
}: {
  refreshKey?: number;
  onOpenShare?: () => void;
}) {
  const [data, setData] = useState<V2Data>({ sessions: [], injuries: [], dailyEntries: [] });
  const [categories, setCategories] = useState<Category[]>([]);
  const [showTable, setShowTable] = useState(false);
  const [statsWindow, setStatsWindow] = useState<Exclude<StatsWindow, 7>>(30);
  const ct = useChartTheme();
  const tooltipStyle = useMemo(() => chartTooltipStyle(ct), [ct]);

  useEffect(() => {
    Promise.all([getAllV2Data(), getAllCategories()]).then(([d, c]) => {
      setData(d);
      setCategories(c);
    });
  }, [refreshKey]);

  const today = todayISO();
  const completeDates = useMemo(() => getCompleteDates(data, today), [data, today]);
  const completeEntries = useMemo(
    () => completeDates.map((date) => ({ date })),
    [completeDates]
  );
  const streak = useMemo(() => currentStreak(completeEntries), [completeEntries]);
  const bestStreak = useMemo(() => longestStreak(completeEntries), [completeEntries]);
  const hours7 = useMemo(() => hoursTrainedLast7Days(data), [data]);

  const dailySeries = useMemo(
    () =>
      dailyStats30Series(data, statsWindow).map((d) => ({
        ...d,
        label: formatDayShort(d.date)
      })),
    [data, statsWindow]
  );
  const { durMax, durTicks } = useMemo(() => {
    const maxDurRaw = Math.max(60, ...dailySeries.map((d) => d.durationMin));
    const max = Math.ceil(maxDurRaw / 60) * 60;
    const step = max <= 300 ? 60 : 120;
    const ticks: number[] = [];
    for (let v = 0; v <= max; v += step) ticks.push(v);
    return { durMax: max, durTicks: ticks };
  }, [dailySeries]);
  const avgSleep = useMemo(() => avgScore(dailySeries.map((d) => d.sleepScore)), [dailySeries]);
  const avgSleepHours = useMemo(() => avgScore(dailySeries.map((d) => d.sleepHours)), [dailySeries]);
  const avgNutrition = useMemo(() => avgScore(dailySeries.map((d) => d.nutritionScore)), [dailySeries]);

  const readiness = useMemo(() => computeReadiness(data), [data]);
  const todayHasRest = useMemo(
    () => data.dailyEntries.some((d) => d.date === today && d.restDay),
    [data.dailyEntries, today]
  );
  const monotonyStrain = useMemo(
    () => computeMonotonyAndStrain(data.sessions, new Date(), todayHasRest),
    [data.sessions, todayHasRest]
  );
  const weekly12 = useMemo(() => weeklyLoadACWRSeries(data.sessions, 12), [data.sessions]);
  const recentWeeks = useMemo(() => [...weekly12].slice(-6).reverse(), [weekly12]);
  const activitySummaries = useMemo(
    () => activityRpeSummaries(data.sessions, statsWindow),
    [data.sessions, statsWindow]
  );

  const painByPart = useMemo(
    () =>
      Object.entries(painByBodyPart(data.injuries, statsWindow))
        .map(([part, v]) => ({
          part: categoryLabel(categories, 'body_part', part).label,
          count: v.count,
          avg: v.count > 0 ? v.totalLevel / v.count : 0,
          max: v.maxLevel
        }))
        .filter((d) => d.count > 0)
        .sort((a, b) => b.count - a.count),
    [data.injuries, categories, statsWindow]
  );

  const injuryTrends = useMemo(
    () => injuryTrendsByBodyPart(data.injuries, statsWindow),
    [data.injuries, statsWindow]
  );

  const windowTitle =
    statsWindow === 'all' ? 'Alle data' : `Siste ${statsWindow} dager`;
  const windowShortTitle = statsWindow === 'all' ? 'alle' : `${statsWindow} d`;

  const tableRows = useMemo(() => logTableRows(data, 90), [data]);
  const hasAnyData =
    data.sessions.length > 0 || data.injuries.length > 0 || data.dailyEntries.length > 0;

  if (showTable) {
    return <LogTable rows={tableRows} onBack={() => setShowTable(false)} />;
  }

  if (!hasAnyData) {
    return (
      <div className="space-y-4">
        <button onClick={() => setShowTable(true)} className="btn-ghost w-full">
          📋 Loggtabell (siste 90 dager)
        </button>
        <EmptyState>
          Ingen data ennå. Registrer dager under <strong>Loggfør</strong>, så dukker statistikken opp her.
        </EmptyState>
      </div>
    );
  }

  const hasSleep = dailySeries.some((d) => d.sleepScore != null || d.sleepHours != null);
  const hasNutrition = dailySeries.some((d) => d.nutritionScore != null);

  return (
    <div className="space-y-4">
      <div className="print-only border-b border-slate-300 pb-2">
        <h1 className="font-display text-lg uppercase tracking-wider text-slate-900">
          Belast – Treningsrapport
        </h1>
        <p className="text-xs text-slate-600">
          Periode: {windowTitle} · Generert {formatDayLong(today)} (anonymisert – ingen kontodata)
        </p>
      </div>

      <div className="no-print space-y-2">
        <button onClick={() => setShowTable(true)} className="btn-ghost w-full">
          📋 Loggtabell (siste 90 dager)
        </button>
        <div className="grid grid-cols-2 gap-2">
          {onOpenShare && (
            <button type="button" onClick={onOpenShare} className="btn-ghost text-xs">
              📤 Del med trener / fysio
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className={`btn-ghost text-xs ${onOpenShare ? '' : 'col-span-2'}`}
          >
            🖨️ Skriv ut / lagre PDF
          </button>
        </div>
      </div>

      {/* Nøkkelkort */}
      <div className="grid grid-cols-3 gap-2.5">
        <StatCard
          label="Dager loggført"
          value={completeDates.length}
          sub="fullført totalt"
          accent="gold"
        />
        <StatCard
          label="Loggestreak"
          value={`${streak} d`}
          sub={`Rekord: ${bestStreak} d`}
          accent="gold"
        />
        <StatCard
          label="Timer (7 d)"
          value={`${hours7.hours.toFixed(1)} t`}
          sub={hours7.includesToday ? 'inkl. i dag' : 'ekskl. i dag'}
          accent="white"
        />
      </div>

      {/* Tidsromvelger */}
      <div className="flex items-center justify-between gap-2 pt-2">
        <SectionHeading>{windowTitle}</SectionHeading>
        <div className="no-print flex gap-1.5">
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={String(opt.id)}
              type="button"
              onClick={() => setStatsWindow(opt.id)}
              aria-pressed={statsWindow === opt.id}
              className={`chip px-2.5 py-1 text-xs ${
                statsWindow === opt.id
                  ? 'border-app-gold bg-app-gold/20 text-app-gold'
                  : 'border-app-border/20 text-app-text/70'
              }`}
            >
              {opt.shortLabel}
            </button>
          ))}
        </div>
      </div>

      <Card>
        <CardTitle>Vektet RPE og varighet – {windowShortTitle}</CardTitle>
        <div className="h-48 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={dailySeries} margin={{ top: 6, right: 4, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} vertical={false} />
              <XAxis dataKey="label" tick={{ fill: ct.tick, fontSize: 10 }} minTickGap={24} />
              <YAxis
                yAxisId="left"
                domain={[0, 10]}
                ticks={[0, 2, 4, 6, 8, 10]}
                tick={{ fill: ct.tick, fontSize: 10 }}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                domain={[0, durMax]}
                ticks={durTicks}
                tick={{ fill: ct.tick, fontSize: 10 }}
                tickFormatter={(v: number) => (v > 0 ? `${v}` : '')}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(
                  v: number,
                  name: string,
                  item: { payload?: { sessionCount: number; loadAU: number } }
                ) => {
                  if (name === 'Varighet') {
                    return [`${v} min (${formatDurationHM(v)})`, 'Varighet'];
                  }
                  const cnt = item.payload?.sessionCount ?? 0;
                  const au = item.payload?.loadAU ?? 0;
                  return [`${v} / 10 (${cnt} ${cnt === 1 ? 'økt' : 'økter'} · ${au} AU)`, 'Vektet RPE'];
                }}
              />
              <Bar
                yAxisId="right"
                dataKey="durationMin"
                fill={ct.loadMid}
                fillOpacity={0.35}
                radius={[4, 4, 0, 0]}
                name="Varighet"
              />
              <Line
                yAxisId="left"
                type="monotone"
                dataKey="weightedRpe"
                stroke={ct.gold}
                strokeWidth={2}
                dot={{ r: 2.5, fill: ct.gold }}
                connectNulls={false}
                name="Vektet RPE"
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-1 text-[11px] text-app-text/55">
          Venstre akse: vektet RPE 0–10 (AU / varighet, gull linje). Høyre akse: varighet i minutter (blå søyler).
        </p>
      </Card>

      <Card>
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <CardTitle className="mb-0">Søvn – {windowShortTitle}</CardTitle>
          <span className="text-xs text-app-text/65">
            {avgSleep != null && (
              <>
                Snitt: <strong className="text-app-text">{avgSleep.toFixed(1)}</strong>
              </>
            )}
            {avgSleepHours != null && (
              <>
                {avgSleep != null ? ' · ' : ''}
                <strong className="text-app-sleep">{avgSleepHours.toFixed(1)} t</strong>
              </>
            )}
          </span>
        </div>
        {!hasSleep ? (
          <p className="text-sm text-app-text/60">Ingen søvnregistreringer i valgt periode.</p>
        ) : (
          <>
            <div className="h-44 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={dailySeries} margin={{ top: 6, right: 4, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: ct.tick, fontSize: 10 }} minTickGap={24} />
                  <YAxis
                    yAxisId="left"
                    domain={[0, 10]}
                    ticks={[0, 2, 4, 6, 8, 10]}
                    tick={{ fill: ct.tick, fontSize: 10 }}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    domain={[0, 12]}
                    ticks={[0, 3, 6, 9, 12]}
                    tick={{ fill: ct.tick, fontSize: 10 }}
                    tickFormatter={(v: number) => (v > 0 ? `${v}t` : '')}
                  />
                  <ReferenceLine yAxisId="left" y={READINESS_CONFIG.sleep.greenMin} stroke="#10b981" strokeOpacity={0.35} strokeDasharray="3 3" />
                  <ReferenceLine yAxisId="left" y={READINESS_CONFIG.sleep.amberMin} stroke="#f59e0b" strokeOpacity={0.35} strokeDasharray="3 3" />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(v: number, name: string) => {
                      if (name === 'Søvnlengde') return [`${v} t`, 'Søvnlengde'];
                      return [`${v} / 10`, 'Søvnkvalitet'];
                    }}
                  />
                  <Bar
                    yAxisId="right"
                    dataKey="sleepHours"
                    fill={ct.sleep}
                    fillOpacity={0.32}
                    radius={[4, 4, 0, 0]}
                    name="Søvnlengde"
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="sleepScore"
                    stroke={ct.sleep}
                    strokeWidth={2}
                    dot={{ r: 2.5, fill: ct.sleep }}
                    connectNulls={false}
                    name="Søvnkvalitet"
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-1 text-[11px] text-app-text/55">
              Venstre akse: søvnkvalitet 1–10 (linje). Høyre akse: søvnlengde 0–12 timer (søyler).
            </p>
          </>
        )}
      </Card>

      <Card>
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <CardTitle className="mb-0">Næring – {windowShortTitle}</CardTitle>
          {avgNutrition != null && (
            <span className="text-xs text-app-text/65">
              Snitt: <strong className="text-app-text">{avgNutrition.toFixed(1)}</strong>
            </span>
          )}
        </div>
        {!hasNutrition ? (
          <p className="text-sm text-app-text/60">Ingen næringsregistreringer i valgt periode.</p>
        ) : (
          <div className="h-40 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dailySeries} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} vertical={false} />
                <XAxis dataKey="label" tick={{ fill: ct.tick, fontSize: 10 }} minTickGap={24} />
                <YAxis domain={[1, 10]} ticks={[2, 4, 6, 8, 10]} tick={{ fill: ct.tick, fontSize: 10 }} />
                <ReferenceLine y={READINESS_CONFIG.nutrition.greenMin} stroke="#10b981" strokeOpacity={0.35} strokeDasharray="3 3" />
                <ReferenceLine y={READINESS_CONFIG.nutrition.amberMin} stroke="#f59e0b" strokeOpacity={0.35} strokeDasharray="3 3" />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number) => [`${v} / 10`, 'Næring']}
                />
                <Line
                  type="monotone"
                  dataKey="nutritionScore"
                  stroke={ct.nutrition}
                  strokeWidth={2}
                  dot={{ r: 2.5, fill: ct.nutrition }}
                  connectNulls={false}
                  name="Næring"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      {/* Detaljerte nedbrytninger som utvider Hjem-statistikken */}
      <SectionHeading>Detaljert analyse</SectionHeading>

      <WeeklyLoadACWRChart
        data={weekly12}
        title="Ukentlig belastning og ACWR (12 uker)"
        rollingAcwr={readiness.acwr.ratio}
      />

      <Card>
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <CardTitle className="mb-0">Monotoni og stress (7 d)</CardTitle>
          <span className="text-[11px] text-app-text/55">
            {monotonyStrain.includesToday ? 'inkl. i dag' : 'ekskl. i dag'}
          </span>
        </div>
        {monotonyStrain.monotony === null ? (
          <p className="text-xs text-app-text/65">
            Trenger variasjon i treningsbelastning de siste 7 dagene for å beregne monotoni og stress.
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-app-border/15 bg-app-surface-deep/60 p-2.5 text-center">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-app-text/55">
                Ukebelastning
              </p>
              <p className="mt-0.5 font-display text-lg text-app-text">
                {monotonyStrain.weeklyLoadAU}
              </p>
              <p className="text-[10px] text-app-text/55">AU</p>
            </div>
            <div className="rounded-xl border border-app-border/15 bg-app-surface-deep/60 p-2.5 text-center">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-app-text/55">
                Monotoni
              </p>
              <p
                className={`mt-0.5 font-display text-lg ${
                  monotonyStrain.level === 'high'
                    ? 'text-app-pain-soft'
                    : monotonyStrain.level === 'moderate'
                      ? 'text-amber-500 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {monotonyStrain.monotony.toFixed(2)}
              </p>
              <p className="text-[10px] text-app-text/55">
                {monotonyStrain.level === 'high'
                  ? 'Høy (>2,0)'
                  : monotonyStrain.level === 'moderate'
                    ? 'Moderat'
                    : 'God variasjon'}
              </p>
            </div>
            <div className="rounded-xl border border-app-border/15 bg-app-surface-deep/60 p-2.5 text-center">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-app-text/55">
                Stress (Strain)
              </p>
              <p className="mt-0.5 font-display text-lg text-app-gold">
                {monotonyStrain.strain}
              </p>
              <p className="text-[10px] text-app-text/55">AU × mon.</p>
            </div>
          </div>
        )}
        <p className="mt-2 text-[11px] leading-relaxed text-app-text/55">
          Høy monotoni (&gt; 2,0) betyr mange like harde/halvharde dager uten tydelige rolige dager eller hviledager, som øker risikoen for slitasje.
        </p>
      </Card>

      <Card>
        <CardTitle>Ukeoversikt (siste 6 uker)</CardTitle>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-app-border/15 text-left text-[10px] font-semibold uppercase tracking-wider text-app-text/50">
                <th className="py-1.5 pr-2">Uke fra</th>
                <th className="py-1.5 pr-2 text-right">Økter</th>
                <th className="py-1.5 pr-2 text-right">Timer</th>
                <th className="py-1.5 pr-2 text-right">AU</th>
                <th className="py-1.5 pr-2 text-right">4u snitt</th>
                <th className="py-1.5 text-right">ACWR</th>
              </tr>
            </thead>
            <tbody>
              {recentWeeks.map((w) => (
                <tr key={w.weekStart} className="border-b border-app-border/10">
                  <td className="py-1.5 pr-2">{formatDayShort(w.weekStart)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{w.sessions}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">
                    {(w.totalDurationMin / 60).toFixed(1)}
                  </td>
                  <td className="py-1.5 pr-2 text-right tabular-nums font-medium">{w.weeklyLoadAU}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums text-app-text/65">
                    {w.chronicLoadAU ?? '–'}
                  </td>
                  <td className="py-1.5 text-right tabular-nums" title={ACWR_AU_ZONE_LABELS[w.zone]}>
                    {w.acwr != null ? (
                      <span
                        className={
                          w.zone === 'danger'
                            ? 'font-semibold text-app-pain-soft'
                            : w.zone === 'high'
                              ? 'font-semibold text-amber-500 dark:text-amber-400'
                              : w.zone === 'sweet'
                                ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                                : 'text-sky-600 dark:text-sky-400'
                        }
                      >
                        {w.acwr.toFixed(2)}
                      </span>
                    ) : (
                      '–'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <RpeByTypeChart
        sessions={data.sessions}
        categories={categories}
        days={statsWindow}
        title={`RPE-trend per økttype (${windowShortTitle})`}
      />

      {activitySummaries.length > 0 && (
        <Card>
          <CardTitle>Belastning per økttype ({windowShortTitle})</CardTitle>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-app-border/15 text-left text-[10px] font-semibold uppercase tracking-wider text-app-text/50">
                  <th className="py-1.5 pr-2">Økttype</th>
                  <th className="py-1.5 pr-2 text-right">Økter</th>
                  <th className="py-1.5 pr-2 text-right">Snitt RPE</th>
                  <th className="py-1.5 pr-2 text-right">Snitt min</th>
                  <th className="py-1.5 text-right">Sum AU</th>
                </tr>
              </thead>
              <tbody>
                {activitySummaries.map((a) => (
                  <tr key={a.key} className="border-b border-app-border/10">
                    <td className="py-1.5 pr-2 font-medium">
                      {categoryLabel(categories, 'activity', a.key).label}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">{a.count}</td>
                    <td className="py-1.5 pr-2 text-right tabular-nums text-app-gold">
                      {a.avgRpe > 0 ? a.avgRpe.toFixed(1) : '–'}
                    </td>
                    <td className="py-1.5 pr-2 text-right tabular-nums">
                      {a.avgDurationMin > 0 ? Math.round(a.avgDurationMin) : '–'}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{a.totalLoadAU}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <ReadinessStrip readiness={readiness} />

      {injuryTrends.length > 0 && (
        <Card>
          <CardTitle>Skade- og smertetrend ({windowShortTitle})</CardTitle>
          <div className="space-y-2.5">
            {injuryTrends.map((t) => {
              const label = categoryLabel(categories, 'body_part', t.bodyPart).label;
              const trendIcon = t.trend === 'up' ? '↗ Økende' : t.trend === 'down' ? '↘ Avtagende' : '→ Stabil';
              const trendCls =
                t.trend === 'up'
                  ? 'text-app-pain-soft'
                  : t.trend === 'down'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-app-text/60';
              return (
                <div
                  key={t.bodyPart}
                  className="rounded-xl border border-app-border/15 bg-app-surface-deep/60 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-app-text">{label}</span>
                    <span className={`font-medium ${trendCls}`}>{trendIcon}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-app-text/65">
                    Sist: <strong className="text-app-pain-soft">{t.latestPain}/10</strong> ({formatDayShort(t.latestDate)}) · Maks {t.maxPain}/10 · {t.count} {t.count === 1 ? 'dag' : 'dager'}
                  </p>
                  {t.points.length >= 2 && (
                    <div className="mt-1.5 flex items-end gap-1" aria-label={`Smertenivåer over tid for ${label}`}>
                      {t.points.slice(-14).map((p) => (
                        <span
                          key={p.date}
                          title={`${formatDayShort(p.date)}: ${p.pain}/10`}
                          style={{ height: `${Math.max(4, p.pain * 2.4)}px` }}
                          className={`inline-block w-2 rounded-sm ${
                            p.pain >= 6
                              ? 'bg-app-pain-soft'
                              : p.pain >= 4
                                ? 'bg-amber-500'
                                : 'bg-amber-300/80'
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {painByPart.length > 0 && (
        <Card>
          <CardTitle>Smerte per kroppsdel ({windowShortTitle})</CardTitle>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={painByPart} layout="vertical" margin={{ top: 5, right: 20, left: 10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={ct.grid} strokeOpacity={0.12} horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fill: ct.tick, fontSize: 11 }} />
                <YAxis type="category" dataKey="part" tick={{ fill: ct.tick, fontSize: 11 }} width={60} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, _name: string, item: { payload?: { avg: number; max: number } }) => [
                    `${v} ganger (snitt ${item.payload?.avg.toFixed(1)}, maks ${item.payload?.max})`,
                    'Smerte'
                  ]}
                />
                <Bar dataKey="count" fill={ct.pain} radius={[0, 6, 6, 0]} name="Antall" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
    </div>
  );
}

function LogTable({ rows, onBack }: { rows: LogTableRow[]; onBack: () => void }) {
  return (
    <div className="space-y-4">
      <button onClick={onBack} className="btn-ghost w-full">
        ← Tilbake til statistikk
      </button>
      <Card>
        <CardTitle>Treningslogg – siste 90 dager</CardTitle>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-app-border/15 text-left text-[11px] font-semibold uppercase tracking-wider text-app-text/50">
                <th className="py-2 pr-2">Dato</th>
                <th className="py-2 pr-2">Dag</th>
                <th className="py-2 pr-2 text-right">Tid (t)</th>
                <th className="py-2 pr-2 text-right">RPE</th>
                <th className="py-2 pr-2 text-right">Søvn</th>
                <th className="py-2 pr-2 text-right">Næring</th>
                <th className="py-2 text-right">Smerte</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.date}
                  className={`border-b border-app-border/10 ${r.logged ? '' : 'text-app-text/40'}`}
                >
                  <td className="py-2 pr-2" title={formatDayLong(r.date)}>
                    {formatDayShort(r.date)}
                  </td>
                  <td className="py-2 pr-2">{r.weekday}</td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {r.restDay ? 'Hvile' : r.durationHours === null ? '–' : r.durationHours.toFixed(1)}
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {r.weightedRpe === null ? (
                      '–'
                    ) : (
                      <span
                        title={`${r.loadAU ?? 0} AU · ${r.sessionCount} ${r.sessionCount === 1 ? 'økt' : 'økter'}`}
                        className={`inline-block min-w-8 rounded-md px-1.5 py-0.5 text-center text-xs font-semibold ${scoreBoxClass('load', Math.round(r.weightedRpe))}`}
                      >
                        {r.weightedRpe.toFixed(1)}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {r.sleepScore === null ? (
                      '–'
                    ) : (
                      <span className={`inline-block min-w-6 rounded-md px-1.5 py-0.5 text-center text-xs font-semibold ${scoreBoxClass('sleep', r.sleepScore)}`}>
                        {r.sleepScore}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums">
                    {r.nutritionScore === null ? (
                      '–'
                    ) : (
                      <span className={`inline-block min-w-6 rounded-md px-1.5 py-0.5 text-center text-xs font-semibold ${scoreBoxClass('nutrition', r.nutritionScore)}`}>
                        {r.nutritionScore}
                      </span>
                    )}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {r.pain > 0 ? (
                      <span className={`inline-block min-w-6 rounded-md px-1.5 py-0.5 text-center text-xs font-semibold ${scoreBoxClass('pain', r.pain)}`}>
                        {r.pain}
                      </span>
                    ) : (
                      '–'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-app-text/50">
          «–» = ikke loggført eller ingen verdi. RPE = vektet dags-RPE (AU / varighet). Smerte = sum av smertenivåer den dagen.
        </p>
      </Card>
    </div>
  );
}
