import { useEffect, useMemo, useState } from 'react';
import type { Category, DayEntry } from '../lib/types';
import { getAllEntries } from '../lib/db';
import { getAllCategories } from '../lib/categories';
import { computeReadiness, weeklyLoadACWRSeries } from '../lib/stats';
import { todayISO } from '../lib/dates';
import { EmptyState } from '../components/ui';
import { ReadinessStrip, RpeByTypeChart, WeeklyLoadACWRChart } from '../components/GoldilocksCharts';

type Tab = 'home' | 'log' | 'stats' | 'settings';

export default function Home({
  onNavigate,
  playerName
}: {
  onNavigate: (t: Tab) => void;
  playerName: string;
}) {
  const [entries, setEntries] = useState<DayEntry[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  useEffect(() => {
    getAllEntries().then(setEntries);
    getAllCategories().then(setCategories);
  }, []);

  const readiness = useMemo(() => computeReadiness(entries), [entries]);
  const weeklyAcwr = useMemo(() => weeklyLoadACWRSeries(entries, 8), [entries]);
  const today = useMemo(() => entries.find((e) => e.date === todayISO()), [entries]);

  return (
    <div className="space-y-4">
      <div className="card relative overflow-hidden p-5">
        <div className="absolute -right-8 -top-8 h-32 w-32 rounded-full bg-app-gold/10" />
        <p className="text-xs font-semibold uppercase tracking-widest text-app-gold">
          {playerName ? `Heia, ${playerName}!` : 'Velkommen!'}
        </p>
        <h2 className="mt-1 font-display text-xl text-app-text">
          {today
            ? today.pains.length > 0
              ? 'Dag registrert – følg med på smertene'
              : 'Bra jobbet i dag!'
            : 'Klar for dagens økt?'}
        </h2>
        <p className="mt-1 text-sm text-app-text/65">
          {entries.length === 0
            ? 'Ingen dager loggført ennå. Trykk på Loggfør for å komme i gang.'
            : `${entries.length} dager loggført`}
        </p>
        <button onClick={() => onNavigate('log')} className="btn-primary mt-4">
          {today ? 'Se dagens registrering' : 'Loggfør dagens økt'}
        </button>
      </div>

      {entries.length === 0 ? (
        <EmptyState>
          Statistikk vises når første dag er registrert. Gå til <strong>Loggfør</strong>.
        </EmptyState>
      ) : (
        <>
          <ReadinessStrip readiness={readiness} />
          <WeeklyLoadACWRChart data={weeklyAcwr} title="Ukentlig belastning og ACWR (8 uker)" />
          <RpeByTypeChart entries={entries} categories={categories} days={60} />

          <button onClick={() => onNavigate('stats')} className="btn-ghost w-full">
            Åpne full statistikk 📊
          </button>
        </>
      )}
    </div>
  );
}
