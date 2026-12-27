import { useEffect, useMemo, useState } from 'react';
import type { Category, V2Data } from '../lib/types';
import { getAllV2Data, getSettings } from '../lib/db';
import { getAllCategories } from '../lib/categories';
import { computeReadiness, weeklyLoadACWRSeries } from '../lib/stats';
import {
  deriveMissingStartDate,
  getCompleteDates,
  getDayStatus,
  getIncompleteActionDays,
  groupV2ByDate
} from '../lib/completeness';
import { formatDayShort, todayISO } from '../lib/dates';
import { Card, CardTitle, EmptyState } from '../components/ui';
import { ReadinessStrip, RpeByTypeChart, WeeklyLoadACWRChart } from '../components/GoldilocksCharts';

type Tab = 'home' | 'log' | 'stats' | 'settings';

export default function Home({
  onNavigate,
  playerName,
  refreshKey = 0
}: {
  onNavigate: (t: Tab, date?: string) => void;
  playerName: string;
  refreshKey?: number;
}) {
  const [data, setData] = useState<V2Data>({ sessions: [], injuries: [], dailyEntries: [] });
  const [categories, setCategories] = useState<Category[]>([]);
  const [missingOverride, setMissingOverride] = useState<string | undefined>(undefined);

  useEffect(() => {
    Promise.all([getAllV2Data(), getAllCategories(), getSettings()]).then(([d, c, s]) => {
      setData(d);
      setCategories(c);
      setMissingOverride(s.missingDayStartDate);
    });
  }, [refreshKey]);

  const today = todayISO();
  const missingStartDate = useMemo(
    () => deriveMissingStartDate(data, missingOverride),
    [data, missingOverride]
  );
  const readiness = useMemo(() => computeReadiness(data), [data]);
  const weeklyAcwr = useMemo(() => weeklyLoadACWRSeries(data.sessions, 8), [data.sessions]);
  const completeDates = useMemo(() => getCompleteDates(data, today), [data, today]);
  const incompleteDays = useMemo(
    () => getIncompleteActionDays(data, 3, new Date(), missingStartDate),
    [data, missingStartDate]
  );

  const { sessionsByDate, injuriesByDate, dailyByDate } = useMemo(
    () => groupV2ByDate(data),
    [data]
  );
  const todayStatus = getDayStatus(
    today,
    sessionsByDate.get(today) ?? [],
    injuriesByDate.get(today) ?? [],
    dailyByDate.get(today),
    today,
    missingStartDate
  );
  const todayInjuries = injuriesByDate.get(today) ?? [];
  const hasAnyData =
    data.sessions.length > 0 || data.injuries.length > 0 || data.dailyEntries.length > 0;

  return (
    <div className="space-y-4">
      <div className="card relative overflow-hidden p-5">
        <div className="absolute -right-8 -top-8 h-32 w-32 rounded-full bg-app-gold/10" />
        <p className="text-xs font-semibold uppercase tracking-widest text-app-gold">
          {playerName ? `Heia, ${playerName}!` : 'Velkommen!'}
        </p>
        <h2 className="mt-1 font-display text-xl text-app-text">
          {todayStatus === 'complete'
            ? todayInjuries.length > 0
              ? 'Dag fullført – følg med på smertene'
              : 'Bra jobbet i dag!'
            : todayStatus === 'incomplete'
              ? 'Dagens logging er ufullstendig'
              : 'Klar for dagens økt?'}
        </h2>
        <p className="mt-1 text-sm text-app-text/65">
          {!hasAnyData
            ? 'Ingen dager loggført ennå. Trykk på Loggfør for å komme i gang.'
            : `${completeDates.length} fullførte dager · ${data.sessions.length} økter`}
        </p>
        <button onClick={() => onNavigate('log', today)} className="btn-primary mt-4">
          {todayStatus === 'complete'
            ? 'Se dagens registrering'
            : todayStatus === 'incomplete'
              ? 'Fullfør dagens logging'
              : 'Loggfør dagens økt'}
        </button>
      </div>

      {incompleteDays.length > 0 && (
        <Card className="border-amber-500/35 bg-amber-500/10">
          <CardTitle className="mb-2 text-amber-600 dark:text-amber-400">
            Mangler / ufullstendig logging
          </CardTitle>
          <p className="mb-2.5 text-xs text-app-text/75">
            Trykk på en dag for å fullføre registreringen i Loggfør:
          </p>
          <div className="flex flex-wrap gap-2">
            {incompleteDays.map((d) => {
              const cls =
                d.status === 'missing'
                  ? 'border-cal-missing/60 bg-cal-missing text-white'
                  : 'border-cal-incomplete/60 bg-cal-incomplete text-[#0c1826]';
              return (
                <button
                  key={d.date}
                  type="button"
                  onClick={() => onNavigate('log', d.date)}
                  className={`chip px-3 py-1 text-xs font-semibold ${cls}`}
                >
                  {formatDayShort(d.date)}
                  {d.status === 'incomplete' ? ' · ufullstendig' : ' · mangler'}
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {!hasAnyData ? (
        <EmptyState>
          Statistikk vises når første dag er registrert. Gå til <strong>Loggfør</strong>.
        </EmptyState>
      ) : (
        <>
          <ReadinessStrip readiness={readiness} />
          <WeeklyLoadACWRChart
            data={weeklyAcwr}
            title="Ukentlig belastning og ACWR (8 uker)"
            rollingAcwr={readiness.acwr.ratio}
          />
          <RpeByTypeChart sessions={data.sessions} categories={categories} days={60} />

          <button onClick={() => onNavigate('stats')} className="btn-ghost w-full">
            Åpne full statistikk 📊
          </button>
        </>
      )}
    </div>
  );
}
