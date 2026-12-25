import { useEffect, useMemo, useState } from 'react';
import {
  addDays,
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  startOfMonth,
  startOfWeek
} from 'date-fns';
import { nb } from 'date-fns/locale';
import type {
  ActivityType,
  BodyPart,
  Category,
  DailyEntry,
  InjuryEntry,
  SessionEntry,
  V2Data
} from '../lib/types';
import { categoryLabel, getAllCategories } from '../lib/categories';
import {
  deleteInjury,
  deleteSession,
  getAllV2Data,
  saveDailyEntry,
  saveInjury,
  saveSession,
  setRestDay
} from '../lib/db';
import { syncManager } from '../lib/sync';
import { makeUuid } from '../lib/migrationSplit';
import {
  getDayStatus,
  groupV2ByDate,
  isEffectiveRestDay,
  requiresSleepHours,
  type DayStatus
} from '../lib/completeness';
import {
  formatDayLong,
  isToday,
  parseDay,
  toISODate,
  todayISO,
  WEEKDAY_LABELS
} from '../lib/dates';
import { formatDurationHM } from '../lib/stats';
import { Card, CardTitle, Slider, loadLabel, painLabel } from '../components/ui';

interface LogProps {
  onSaved: () => void;
  initialDate?: string;
}

const DURATION_PRESETS = [30, 60, 90, 120];

const STATUS_BADGE: Record<DayStatus, { label: string; cls: string }> = {
  complete: { label: 'Fullført', cls: 'bg-cal-complete text-black' },
  incomplete: { label: 'Ufullstendig', cls: 'bg-cal-incomplete text-[#0c1826]' },
  missing: { label: 'Mangler', cls: 'bg-cal-missing text-white' },
  empty: { label: 'Ikke loggført', cls: 'bg-app-hover/10 text-app-text/65' },
  future: { label: 'Fremtid', cls: 'bg-app-hover/10 text-app-text/50' }
};

export default function Log({ onSaved, initialDate }: LogProps) {
  const [selectedDate, setSelectedDate] = useState(() => initialDate ?? todayISO());
  const [month, setMonth] = useState(() =>
    startOfMonth(parseDay(initialDate ?? todayISO()))
  );
  const [data, setData] = useState<V2Data>({ sessions: [], injuries: [], dailyEntries: [] });
  const [categories, setCategories] = useState<Category[]>([]);

  // Økt-skjema
  const [showSessionForm, setShowSessionForm] = useState(false);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [sessActivity, setSessActivity] = useState<ActivityType>('');
  const [sessRpe, setSessRpe] = useState(5);
  const [sessDuration, setSessDuration] = useState<number | undefined>(60);
  const [sessNote, setSessNote] = useState('');
  const [sessMsg, setSessMsg] = useState('');
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);

  // Skade-skjema
  const [showInjuryForm, setShowInjuryForm] = useState(false);
  const [editingInjuryId, setEditingInjuryId] = useState<string | null>(null);
  const [injBodyPart, setInjBodyPart] = useState<BodyPart>('');
  const [injPain, setInjPain] = useState(3);
  const [injNote, setInjNote] = useState('');
  const [injMsg, setInjMsg] = useState('');
  const [confirmDeleteInjuryId, setConfirmDeleteInjuryId] = useState<string | null>(null);

  // Daglig-skjema
  const [dailySleepScore, setDailySleepScore] = useState<number | undefined>(undefined);
  const [dailySleepHours, setDailySleepHours] = useState<number | undefined>(undefined);
  const [dailyNutritionScore, setDailyNutritionScore] = useState<number | undefined>(undefined);
  const [dailyNote, setDailyNote] = useState('');
  const [dailyMsg, setDailyMsg] = useState('');

  const reload = async () => {
    const [nextData, nextCats] = await Promise.all([getAllV2Data(), getAllCategories()]);
    setData(nextData);
    setCategories(nextCats);
  };

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (initialDate) {
      setSelectedDate(initialDate);
      setMonth(startOfMonth(parseDay(initialDate)));
    }
  }, [initialDate]);

  const activityCategories = useMemo(
    () =>
      categories
        .filter((c) => c.kind === 'activity' && c.active)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categories]
  );
  const bodyPartCategories = useMemo(
    () =>
      categories
        .filter((c) => c.kind === 'body_part' && c.active)
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [categories]
  );

  const defaultActivity = activityCategories[0]?.key ?? 'trening_akademi';
  const defaultBodyPart = bodyPartCategories[0]?.key ?? 'annet';

  const { sessionsByDate, injuriesByDate, dailyByDate } = useMemo(
    () => groupV2ByDate(data),
    [data]
  );

  const daySessions = useMemo(
    () => sessionsByDate.get(selectedDate) ?? [],
    [sessionsByDate, selectedDate]
  );
  const dayInjuries = useMemo(
    () => injuriesByDate.get(selectedDate) ?? [],
    [injuriesByDate, selectedDate]
  );
  const dayDaily = useMemo(() => dailyByDate.get(selectedDate), [dailyByDate, selectedDate]);
  const isRest = isEffectiveRestDay(daySessions, dayDaily);
  const today = todayISO();
  const dayStatus = getDayStatus(selectedDate, daySessions, dayInjuries, dayDaily, today);

  // Synk daglig-skjema når valgt dag eller innlastede data endres
  useEffect(() => {
    setDailySleepScore(dayDaily?.sleepScore);
    setDailySleepHours(dayDaily?.sleepHours);
    setDailyNutritionScore(dayDaily?.nutritionScore);
    setDailyNote(dayDaily?.note ?? '');
  }, [selectedDate, dayDaily?.updatedAt]);

  // Nullstill skjema-meldinger og valgt redigering når bruker bytter dato
  const resetSessionForm = () => {
    setShowSessionForm(false);
    setEditingSessionId(null);
    setSessActivity(defaultActivity);
    setSessRpe(5);
    setSessDuration(60);
    setSessNote('');
    setConfirmDeleteSessionId(null);
  };

  const resetInjuryForm = () => {
    setShowInjuryForm(false);
    setEditingInjuryId(null);
    setInjBodyPart(defaultBodyPart);
    setInjPain(3);
    setInjNote('');
    setConfirmDeleteInjuryId(null);
  };

  useEffect(() => {
    resetSessionForm();
    resetInjuryForm();
    setSessMsg('');
    setInjMsg('');
    setDailyMsg('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  useEffect(() => {
    if (!sessActivity && defaultActivity) setSessActivity(defaultActivity);
  }, [defaultActivity, sessActivity]);

  useEffect(() => {
    if (!injBodyPart && defaultBodyPart) setInjBodyPart(defaultBodyPart);
  }, [defaultBodyPart, injBodyPart]);

  const flash = (setter: (v: string) => void, msg: string) => {
    setter(msg);
    setTimeout(() => setter(''), 2500);
  };

  const selectDate = (iso: string) => {
    setSelectedDate(iso);
    setMonth(startOfMonth(parseDay(iso)));
  };

  // --- Økter ---
  const handleSaveSession = async () => {
    const activity = sessActivity || defaultActivity;
    if (!activity) {
      flash(setSessMsg, 'Velg en aktivitetstype.');
      return;
    }
    const existing = editingSessionId
      ? daySessions.find((s) => s.id === editingSessionId)
      : undefined;
    const entry: SessionEntry = {
      id: existing?.id ?? makeUuid(),
      date: selectedDate,
      activity,
      rpe: sessRpe,
      durationMin: sessDuration != null && sessDuration >= 0 ? Math.round(sessDuration) : undefined,
      note: sessNote.trim() || undefined,
      updatedAt: new Date().toISOString()
    };
    const wasRest = isRest;
    // saveSession() fjerner automatisk restDay=true i samme transaksjon
    await saveSession(entry);
    resetSessionForm();
    await reload();
    onSaved();
    void syncManager.sync();
    flash(
      setSessMsg,
      existing
        ? 'Økt oppdatert ✔'
        : wasRest
          ? 'Økt lagret (hviledag fjernet) ✔'
          : 'Økt lagret ✔'
    );
  };

  const startEditSession = (s: SessionEntry) => {
    setShowSessionForm(true);
    setEditingSessionId(s.id);
    setSessActivity(s.activity);
    setSessRpe(s.rpe);
    setSessDuration(s.durationMin);
    setSessNote(s.note ?? '');
    setConfirmDeleteSessionId(null);
  };

  const handleDeleteSession = async (id: string) => {
    await deleteSession(id);
    if (editingSessionId === id) resetSessionForm();
    setConfirmDeleteSessionId(null);
    await reload();
    onSaved();
    void syncManager.sync();
    flash(setSessMsg, 'Økt slettet');
  };

  const handleToggleRestDay = async (next: boolean) => {
    const ok = await setRestDay(selectedDate, next);
    if (!ok) {
      flash(setSessMsg, 'Kan ikke markere hviledag når dagen har økter.');
      return;
    }
    await reload();
    onSaved();
    void syncManager.sync();
    flash(setSessMsg, next ? 'Merket som hviledag ✔' : 'Hviledag fjernet');
  };

  // --- Skader ---
  const handleSaveInjury = async () => {
    const bodyPart = injBodyPart || defaultBodyPart;
    if (!bodyPart) {
      flash(setInjMsg, 'Velg kroppsdel.');
      return;
    }
    const existing = editingInjuryId
      ? dayInjuries.find((i) => i.id === editingInjuryId)
      : undefined;
    const entry: InjuryEntry = {
      id: existing?.id ?? makeUuid(),
      date: selectedDate,
      bodyPart,
      pain: injPain,
      note: injNote.trim() || undefined,
      updatedAt: new Date().toISOString()
    };
    await saveInjury(entry);
    resetInjuryForm();
    await reload();
    onSaved();
    void syncManager.sync();
    flash(setInjMsg, existing ? 'Skade oppdatert ✔' : 'Skade lagret ✔');
  };

  const startEditInjury = (i: InjuryEntry) => {
    setShowInjuryForm(true);
    setEditingInjuryId(i.id);
    setInjBodyPart(i.bodyPart);
    setInjPain(i.pain);
    setInjNote(i.note ?? '');
    setConfirmDeleteInjuryId(null);
  };

  const handleDeleteInjury = async (id: string) => {
    await deleteInjury(id);
    if (editingInjuryId === id) resetInjuryForm();
    setConfirmDeleteInjuryId(null);
    await reload();
    onSaved();
    void syncManager.sync();
    flash(setInjMsg, 'Skade slettet');
  };

  // --- Daglig logging ---
  const handleSaveDaily = async () => {
    const entry: DailyEntry = {
      id: dayDaily?.id ?? makeUuid(),
      date: selectedDate,
      sleepScore: dailySleepScore,
      sleepHours: dailySleepHours,
      nutritionScore: dailyNutritionScore,
      restDay: daySessions.length > 0 ? false : Boolean(dayDaily?.restDay),
      note: dailyNote.trim() || undefined,
      updatedAt: new Date().toISOString()
    };
    await saveDailyEntry(entry);
    await reload();
    onSaved();
    void syncManager.sync();
    flash(setDailyMsg, 'Daglig logging lagret ✔');
  };

  // --- Kalender ---
  const calendarDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
    const end = endOfWeek(endOfMonth(month), { weekStartsOn: 1 });
    const days: Date[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
    return days;
  }, [month]);

  const dayCellClass = (iso: string): string => {
    const s = sessionsByDate.get(iso) ?? [];
    const inj = injuriesByDate.get(iso) ?? [];
    const d = dailyByDate.get(iso);
    const status = getDayStatus(iso, s, inj, d, today);

    const base =
      'relative flex h-11 items-center justify-center rounded-xl text-sm transition-colors';
    const hasInjury = inj.length > 0;
    const isSelected = iso === selectedDate;
    const injuryRing = hasInjury ? 'ring-2 ring-app-pain-soft' : '';
    const selectedRing = isSelected
      ? hasInjury
        ? 'outline outline-2 outline-offset-1 outline-app-gold'
        : 'ring-2 ring-app-gold'
      : '';

    let bgClass: string;
    if (status === 'complete') {
      bgClass = 'bg-cal-complete text-black font-semibold';
    } else if (status === 'incomplete') {
      bgClass = 'bg-cal-incomplete text-[#0c1826] font-semibold';
    } else if (status === 'missing') {
      bgClass = 'bg-cal-missing text-white font-medium';
    } else if (status === 'future') {
      bgClass = 'opacity-40 text-app-text/70';
    } else {
      bgClass = isToday(iso)
        ? 'font-bold text-app-gold hover:bg-app-hover/10'
        : 'text-app-text/85 hover:bg-app-hover/10';
    }
    return `${base} ${bgClass} ${injuryRing} ${selectedRing}`;
  };

  const badge = STATUS_BADGE[dayStatus];
  const needsHoursHint =
    requiresSleepHours(selectedDate) && dayDaily?.sleepHours == null && selectedDate <= today;

  return (
    <div className="space-y-4">
      {/* Kalender */}
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <button
            className="btn-ghost px-3 py-1.5"
            onClick={() => setMonth((m) => addMonths(m, -1))}
            aria-label="Forrige måned"
          >
            ←
          </button>
          <span className="font-display text-sm uppercase tracking-widest text-app-text">
            {format(month, 'MMMM yyyy', { locale: nb })}
          </span>
          <button
            className="btn-ghost px-3 py-1.5"
            onClick={() => setMonth((m) => addMonths(m, 1))}
            disabled={isSameMonth(month, startOfMonth(new Date()))}
            aria-label="Neste måned"
          >
            →
          </button>
        </div>

        <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-app-text/50">
          {WEEKDAY_LABELS.map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1">
          {calendarDays.map((d) => {
            const iso = toISODate(d);
            const hasInj = (injuriesByDate.get(iso)?.length ?? 0) > 0;
            return (
              <button
                key={iso}
                onClick={() => selectDate(iso)}
                className={dayCellClass(iso)}
                aria-label={formatDayLong(iso)}
              >
                {format(d, 'd')}
                {hasInj && (
                  <span className="absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-app-pain-soft" />
                )}
              </button>
            );
          })}
        </div>

        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-app-text/65">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-cal-complete" /> Fullført
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-cal-incomplete" /> Ufullstendig
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-cal-missing" /> Mangler (fra 16.11)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full ring-2 ring-app-pain-soft" /> Skade
          </span>
        </div>
      </Card>

      {/* Valgt dag header */}
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="font-display text-sm uppercase tracking-wider text-app-text">
          {formatDayLong(selectedDate)}
        </h2>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}>
          {badge.label}
        </span>
      </div>

      {/* 1. Økter */}
      <Card>
        <div className="mb-3 flex items-center justify-between gap-2">
          <CardTitle className="mb-0">Økter</CardTitle>
          {daySessions.length === 0 && !isRest && (
            <button
              type="button"
              onClick={() => void handleToggleRestDay(true)}
              className="rounded-lg border border-app-border/25 px-3 py-1 text-xs font-medium text-app-text/80 hover:bg-app-hover/10"
            >
              Merk som hviledag
            </button>
          )}
        </div>

        {/* Hviledag-banner (kun når ingen økter finnes) */}
        {isRest && (
          <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-app-border/20 bg-app-hover/10 px-3 py-2.5">
            <div>
              <p className="text-sm font-semibold text-app-text">Hviledag registrert</p>
              <p className="text-[11px] text-app-text/60">
                Legger du til en økt under, fjernes hviledag automatisk.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleToggleRestDay(false)}
              className="shrink-0 rounded-lg border border-app-border/25 px-2.5 py-1 text-xs text-app-text/75 hover:bg-app-hover/10"
            >
              Fjern
            </button>
          </div>
        )}

        {/* Eksisterende økter */}
        {daySessions.length > 0 && (
          <div className="mb-4 space-y-2">
            {daySessions.map((s) => {
              const cat = categoryLabel(categories, 'activity', s.activity);
              const au = s.durationMin && s.durationMin > 0 ? s.rpe * s.durationMin : null;
              return (
                <div
                  key={s.id}
                  className={`rounded-xl border p-3 ${
                    editingSessionId === s.id
                      ? 'border-app-gold bg-app-gold/10'
                      : 'border-app-border/15 bg-app-surface-deep/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-app-text">{cat.label}</p>
                      <p className="mt-0.5 text-xs text-app-text/70">
                        RPE <strong className="text-app-gold">{s.rpe}</strong>/10
                        {s.durationMin != null ? ` · ${s.durationMin} min` : ''}
                        {au != null ? ` · ${au} AU` : ''}
                      </p>
                      {s.note && (
                        <p className="mt-1 text-xs text-app-text/55">{s.note}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEditSession(s)}
                        className="rounded-lg px-2 py-1 text-xs font-medium text-app-gold hover:bg-app-gold/15"
                      >
                        Rediger
                      </button>
                      {confirmDeleteSessionId === s.id ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteSession(s.id)}
                          className="rounded-lg bg-app-pain-soft/20 px-2 py-1 text-xs font-medium text-app-pain-soft"
                        >
                          Bekreft
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSessionId(s.id)}
                          className="rounded-lg px-2 py-1 text-xs text-app-pain-soft hover:bg-app-pain-soft/15"
                        >
                          Slett
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Skjema for ny/redigert økt (ekspanderbart) */}
        {!showSessionForm ? (
          <div className="space-y-2">
            {sessMsg && <p className="text-center text-xs font-medium text-app-gold">{sessMsg}</p>}
            <button
              type="button"
              onClick={() => {
                setSessMsg('');
                setShowSessionForm(true);
              }}
              className="btn-primary w-full"
            >
              + Legg til økt
            </button>
          </div>
        ) : (
          <div className="space-y-4 rounded-xl border border-dashed border-app-border/20 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
              {editingSessionId ? 'Rediger økt' : 'Ny økt'}
            </p>

            <div className="flex flex-wrap gap-2">
              {activityCategories.map((c) => {
                const active = sessActivity === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setSessActivity(c.key)}
                    aria-pressed={active}
                    className={`chip ${
                      active
                        ? 'border-app-gold bg-app-gold/20 text-app-gold'
                        : 'border-app-border/20 text-app-text/70 hover:border-app-border/40'
                    }`}
                  >
                    {active ? '✓ ' : ''}
                    {c.label}
                  </button>
                );
              })}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
                  RPE (belastning)
                </span>
                <span className="font-display text-lg text-app-gold">
                  {sessRpe}{' '}
                  <span className="font-body text-xs text-app-text/60">· {loadLabel(sessRpe)}</span>
                </span>
              </div>
              <Slider value={sessRpe} onChange={setSessRpe} ariaLabel="RPE for økt" />
              <div className="mt-1 flex justify-between text-[10px] text-app-text/40">
                <span>1</span>
                <span>10</span>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
                  Varighet
                </p>
                {sessDuration != null && sessDuration > 0 && (
                  <span
                    className="rounded-md bg-app-gold/15 px-2 py-0.5 text-xs font-medium text-app-gold"
                    title={`${sessDuration} min = ${formatDurationHM(sessDuration)}`}
                  >
                    {formatDurationHM(sessDuration)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {DURATION_PRESETS.map((min) => {
                  const active = sessDuration === min;
                  return (
                    <button
                      key={min}
                      type="button"
                      onClick={() => setSessDuration(active ? undefined : min)}
                      aria-pressed={active}
                      title={formatDurationHM(min)}
                      className={`chip ${
                        active
                          ? 'border-app-gold bg-app-gold/20 text-app-gold'
                          : 'border-app-border/20 text-app-text/70 hover:border-app-border/40'
                      }`}
                    >
                      {min} min
                    </button>
                  );
                })}
              </div>
              <div
                className="mt-2 flex items-center gap-2"
                title={sessDuration != null ? `${sessDuration} min = ${formatDurationHM(sessDuration)}` : undefined}
              >
                <button
                  type="button"
                  onClick={() => setSessDuration(Math.max(0, (sessDuration ?? 0) - 10))}
                  className="btn-ghost px-3 py-2 text-xs font-semibold"
                  aria-label="Trekk fra 10 minutter"
                >
                  −10
                </button>
                <input
                  type="number"
                  min={0}
                  max={360}
                  inputMode="numeric"
                  placeholder="min"
                  title={sessDuration != null ? formatDurationHM(sessDuration) : 'Varighet i minutter'}
                  value={sessDuration ?? ''}
                  onChange={(e) =>
                    setSessDuration(e.target.value === '' ? undefined : Number(e.target.value))
                  }
                  className="w-24 rounded-xl border border-app-border/20 bg-app-surface-deep px-3 py-2 text-center text-sm text-app-text outline-none focus:border-app-gold"
                />
                <button
                  type="button"
                  onClick={() => setSessDuration(Math.min(360, (sessDuration ?? 0) + 10))}
                  className="btn-ghost px-3 py-2 text-xs font-semibold"
                  aria-label="Legg til 10 minutter"
                >
                  +10
                </button>
                <span className="text-xs text-app-text/60">min</span>
              </div>
            </div>

            <input
              type="text"
              placeholder="Notat til økten (valgfritt)"
              value={sessNote}
              onChange={(e) => setSessNote(e.target.value)}
              className="w-full rounded-xl border border-app-border/20 bg-app-surface-deep px-3 py-2 text-sm text-app-text outline-none placeholder:text-app-text/35 focus:border-app-gold"
            />

            {sessMsg && <p className="text-center text-xs font-medium text-app-gold">{sessMsg}</p>}

            <div className="flex gap-2">
              <button type="button" onClick={() => void handleSaveSession()} className="btn-primary flex-1">
                {editingSessionId ? 'Oppdater økt' : 'Lagre økt'}
              </button>
              <button type="button" onClick={resetSessionForm} className="btn-ghost">
                Avbryt
              </button>
            </div>
          </div>
        )}
      </Card>

      {/* 2. Skader */}
      <Card>
        <CardTitle>Skader og vondter</CardTitle>

        {dayInjuries.length > 0 && (
          <div className="mb-4 space-y-2">
            {dayInjuries.map((inj) => {
              const cat = categoryLabel(categories, 'body_part', inj.bodyPart);
              return (
                <div
                  key={inj.id}
                  className={`rounded-xl border p-3 ${
                    editingInjuryId === inj.id
                      ? 'border-app-pain-soft bg-app-pain-soft/15'
                      : 'border-app-pain-soft/30 bg-app-surface-deep/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-app-text">{cat.label}</p>
                      <p className="mt-0.5 text-xs text-app-text/70">
                        Smerte <strong className="text-app-pain-soft">{inj.pain}</strong>/10 ·{' '}
                        {painLabel(inj.pain)}
                      </p>
                      {inj.note && (
                        <p className="mt-1 text-xs text-app-text/55">{inj.note}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEditInjury(inj)}
                        className="rounded-lg px-2 py-1 text-xs font-medium text-app-gold hover:bg-app-gold/15"
                      >
                        Rediger
                      </button>
                      {confirmDeleteInjuryId === inj.id ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteInjury(inj.id)}
                          className="rounded-lg bg-app-pain-soft/20 px-2 py-1 text-xs font-medium text-app-pain-soft"
                        >
                          Bekreft
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteInjuryId(inj.id)}
                          className="rounded-lg px-2 py-1 text-xs text-app-pain-soft hover:bg-app-pain-soft/15"
                        >
                          Slett
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Skjema for ny/redigert skade (ekspanderbart) */}
        {!showInjuryForm ? (
          <div className="space-y-2">
            {injMsg && <p className="text-center text-xs font-medium text-app-gold">{injMsg}</p>}
            <button
              type="button"
              onClick={() => {
                setInjMsg('');
                setShowInjuryForm(true);
              }}
              className="btn-ghost w-full border-app-pain-soft/50 text-app-pain-soft hover:bg-app-pain-soft/15"
            >
              + Legg til skade
            </button>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-dashed border-app-border/20 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
              {editingInjuryId ? 'Rediger skade' : 'Ny skade / vondt'}
            </p>

            <select
              value={injBodyPart}
              onChange={(e) => setInjBodyPart(e.target.value)}
              className="w-full rounded-xl border border-app-border/20 bg-app-surface-deep px-3 py-2 text-sm text-app-text outline-none focus:border-app-gold"
              aria-label="Kroppsdel"
            >
              {bodyPartCategories.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs text-app-text/60">Smertenivå</span>
                <span className="font-display text-base text-app-pain-soft">
                  {injPain}{' '}
                  <span className="font-body text-[11px] text-app-text/60">
                    · {painLabel(injPain)}
                  </span>
                </span>
              </div>
              <Slider
                value={injPain}
                onChange={setInjPain}
                variant="pain"
                ariaLabel="Smertenivå"
              />
            </div>

            <input
              type="text"
              placeholder="Kommentar (valgfritt)"
              value={injNote}
              onChange={(e) => setInjNote(e.target.value)}
              className="w-full rounded-xl border border-app-border/20 bg-app-surface-deep px-3 py-2 text-sm text-app-text outline-none placeholder:text-app-text/35 focus:border-app-gold"
            />

            {injMsg && <p className="text-center text-xs font-medium text-app-gold">{injMsg}</p>}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleSaveInjury()}
                className="btn-ghost flex-1 border-app-pain-soft/50 text-app-pain-soft hover:bg-app-pain-soft/15"
              >
                {editingInjuryId ? 'Oppdater skade' : 'Lagre skade'}
              </button>
              <button type="button" onClick={resetInjuryForm} className="btn-ghost">
                Avbryt
              </button>
            </div>
          </div>
        )}
      </Card>

      {/* 3. Daglig logging (nederst) */}
      <Card>
        <CardTitle>Daglig logging</CardTitle>

        <div className="space-y-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
                Søvnkvalitet
              </p>
              <span className="font-display text-lg text-app-sleep">
                {dailySleepScore ?? '–'}
                {dailySleepScore != null && (
                  <span className="font-body text-xs text-app-text/60"> / 10</span>
                )}
              </span>
            </div>
            <Slider
              value={dailySleepScore ?? 7}
              onChange={setDailySleepScore}
              variant="sleep"
              ariaLabel="Søvnkvalitet"
            />
            <div className="mt-1 flex items-center justify-between text-[10px] text-app-text/40">
              <span>1 · Dårlig</span>
              <button
                type="button"
                onClick={() => setDailySleepScore(undefined)}
                className="text-app-text/50 underline hover:text-app-text/70"
              >
                Fjern
              </button>
              <span>10 · Utmerket</span>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
                Søvnlengde (timer){needsHoursHint ? ' *' : ''}
              </p>
              <span className="font-display text-lg text-app-sleep">
                {dailySleepHours != null ? `${dailySleepHours} t` : '–'}
              </span>
            </div>
            <Slider
              value={dailySleepHours ?? 8}
              min={0}
              max={12}
              onChange={setDailySleepHours}
              variant="sleep"
              ariaLabel="Søvnlengde i timer"
            />
            <div className="mt-1 flex items-center justify-between text-[10px] text-app-text/40">
              <span>0 t</span>
              <button
                type="button"
                onClick={() => setDailySleepHours(undefined)}
                className="text-app-text/50 underline hover:text-app-text/70"
              >
                Fjern
              </button>
              <span>12 t</span>
            </div>
            {needsHoursHint && (
              <p className="mt-1 text-[11px] text-amber-500 dark:text-amber-400">
                * Påkrevd for fullført dag fra 26.12.26.
              </p>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
                Næringskvalitet
              </p>
              <span className="font-display text-lg text-app-nutrition">
                {dailyNutritionScore ?? '–'}
                {dailyNutritionScore != null && (
                  <span className="font-body text-xs text-app-text/60"> / 10</span>
                )}
              </span>
            </div>
            <Slider
              value={dailyNutritionScore ?? 7}
              onChange={setDailyNutritionScore}
              variant="nutrition"
              ariaLabel="Næringskvalitet"
            />
            <div className="mt-1 flex items-center justify-between text-[10px] text-app-text/40">
              <span>1 · Dårlig</span>
              <button
                type="button"
                onClick={() => setDailyNutritionScore(undefined)}
                className="text-app-text/50 underline hover:text-app-text/70"
              >
                Fjern
              </button>
              <span>10 · Utmerket</span>
            </div>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-app-text/60">
              Daglig kommentar (valgfritt)
            </p>
            <textarea
              rows={2}
              placeholder="F.eks. dagsform eller annet verdt å notere"
              value={dailyNote}
              onChange={(e) => setDailyNote(e.target.value)}
              className="w-full rounded-xl border border-app-border/20 bg-app-surface-deep px-3 py-2 text-sm text-app-text outline-none placeholder:text-app-text/35 focus:border-app-gold"
            />
          </div>

          {dailyMsg && (
            <p className="text-center text-sm font-medium text-app-gold">{dailyMsg}</p>
          )}

          <button type="button" onClick={() => void handleSaveDaily()} className="btn-primary w-full">
            Lagre daglig
          </button>
        </div>
      </Card>
    </div>
  );
}
