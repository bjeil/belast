import { useEffect, useRef, useState } from 'react';
import {
  clearAllV2Data,
  clearConflicts,
  getAllV2Data,
  getConflicts,
  getSettings,
  saveDailyEntry,
  saveInjury,
  saveSession,
  saveSettings,
  type ConflictRow
} from '../lib/db';
import {
  clearAllCategories,
  getAllCategories,
  saveCategoryRow,
  seedDefaultCategories
} from '../lib/categories';
import { exportBackup, exportCsv, parseBackup } from '../lib/export';
import { formatBuildTime } from '../lib/dates';
import { syncManager, type SyncState } from '../lib/sync';
import { Card, CardTitle } from '../components/ui';
import type { Category, V2Data } from '../lib/types';
import CategoriesEditor from './CategoriesEditor';
import SharePanel from './SharePanel';

interface SettingsProps {
  onThemeChanged: () => void;
}

export default function Settings({ onThemeChanged }: SettingsProps) {
  const [msg, setMsg] = useState('');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [v2Data, setV2Data] = useState<V2Data>({ sessions: [], injuries: [], dailyEntries: [] });
  const [categories, setCategories] = useState<Category[]>([]);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmCloudWipe, setConfirmCloudWipe] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [syncState, setSyncState] = useState<SyncState>(syncManager.getState());
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const sessionCount = v2Data.sessions.length;
  const dailyCount = v2Data.dailyEntries.length;

  const refresh = async () => {
    const [data, cats, settings, conflictRows] = await Promise.all([
      getAllV2Data(),
      getAllCategories(),
      getSettings(),
      getConflicts()
    ]);
    setV2Data(data);
    setCategories(cats);
    setTheme(settings.theme);
    setConflicts(conflictRows);
  };

  useEffect(() => {
    void refresh();
    const unsub = syncManager.subscribe(setSyncState);
    return unsub;
  }, []);

  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(''), 3500);
  };

  const toggleTheme = async () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    await saveSettings({ theme: next });
    onThemeChanged();
  };

  const doExportBackup = async () => {
    const [data, categories] = await Promise.all([getAllV2Data(), getAllCategories()]);
    exportBackup(data, categories);
    flash('Backup lastet ned ✔');
  };

  const doExportCsv = async () => {
    const [data, categories] = await Promise.all([getAllV2Data(), getAllCategories()]);
    exportCsv(data, categories);
    flash('CSV lastet ned ✔');
  };

  const doExportCloud = async () => {
    setBusy(true);
    try {
      const { sessions, injuries, dailyEntries, categories } = await syncManager.exportCloudData();
      exportBackup({ sessions, injuries, dailyEntries }, categories);
      flash(`Eksportert ${sessions.length} økter og ${dailyEntries.length} dager fra skyen ✔`);
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Eksport fra sky feilet');
    }
    setBusy(false);
  };

  const doImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const backup = parseBackup(await file.text());
      for (const s of backup.sessions) {
        await saveSession(s);
      }
      for (const inj of backup.injuries) {
        await saveInjury(inj);
      }
      for (const d of backup.dailyEntries) {
        await saveDailyEntry(d);
      }
      if (backup.categories && backup.categories.length > 0) {
        await seedDefaultCategories();
        for (const c of backup.categories) {
          await saveCategoryRow({ ...c, dirty: true });
        }
      }
      await refresh();
      void syncManager.sync();
      flash(
        `Importert ${backup.sessions.length} økter og ${backup.dailyEntries.length} dager ✔ (synkroniseres)`
      );
    } catch {
      flash('Kunne ikke lese backup-filen. Sjekk at det er riktig fil.');
    }
  };

  const doFullDownload = async () => {
    setBusy(true);
    try {
      const r = await syncManager.fullDownload();
      await refresh();
      flash(`Lastet ned ${r.imported} poster fra skyen (${r.skipped} lokale endringer beholdt)`);
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Nedlasting feilet');
    }
    setBusy(false);
  };

  const doForceSync = async () => {
    await syncManager.sync();
    await refresh();
    flash('Synkronisering fullført ✔');
  };

  const wipeLocal = async () => {
    await clearAllV2Data();
    await clearAllCategories();
    await seedDefaultCategories();
    await refresh();
    setConfirmWipe(false);
    flash('Alle lokale data er slettet');
  };

  const wipeCloud = async () => {
    setBusy(true);
    try {
      await syncManager.deleteAllCloudData();
      await clearAllV2Data();
      await clearAllCategories();
      await seedDefaultCategories();
      await refresh();
      setConfirmCloudWipe(false);
      flash('Alle v2-data slettet — lokalt og i skyen (day_entries-arkivet beholdes)');
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Sletting i sky feilet');
    }
    setBusy(false);
  };

  const lastSyncText = syncState.lastSyncAt
    ? new Date(syncState.lastSyncAt).toLocaleString('nb-NO')
    : 'Aldri';

  return (
    <div className="space-y-4">
      <CategoriesEditor />

      <Card>
        <CardTitle>Synkronisering (sky)</CardTitle>
        <div className="space-y-2 text-sm text-app-text/70">
          <p>
            Status:{' '}
            <strong className="text-app-gold">
              {syncState.status === 'idle' && syncState.pendingPush === 0 && 'Synkronisert ✔'}
              {syncState.status === 'syncing' && 'Synkroniserer …'}
              {syncState.status === 'error' && 'Feil — se under'}
              {syncState.status === 'offline' && 'Offline'}
              {syncState.pendingPush > 0 && ` (${syncState.pendingPush} endringer venter)`}
            </strong>
          </p>
          <p>Sist synkronisert: {lastSyncText}</p>
          {syncState.lastError && (
            <p className="text-app-pain-soft">Feil: {syncState.lastError}</p>
          )}
        </div>
        <div className="mt-3 space-y-2">
          <button onClick={doForceSync} className="btn-ghost w-full" disabled={busy}>
            🔄 Synkroniser nå
          </button>
          <button onClick={doFullDownload} className="btn-ghost w-full" disabled={busy}>
            ⬇️ Last ned alle data fra skyen
          </button>
        </div>
        <p className="mt-3 text-xs text-app-text/50">
          Appen fungerer offline. Endringer lagres lokalt først og synkroniseres automatisk
          når nettet er tilbake — også når den andre enheten gjør endringer.
        </p>
      </Card>

      {conflicts.length > 0 && (
        <Card>
          <CardTitle className="text-amber-500 dark:text-amber-400">
            Synkroniseringskonflikter ({conflicts.length})
          </CardTitle>
          <p className="mb-2 text-xs text-app-text/60">
            Samme post ble endret på to enheter samtidig. Nyeste versjon vant;
            den andre er arkivert her.
          </p>
          <div className="max-h-48 space-y-2 overflow-y-auto">
            {conflicts.map((c) => (
              <div key={c.id} className="rounded-lg border border-amber-400/30 bg-app-surface-deep/60 p-2 text-xs">
                <p className="font-semibold text-app-gold">
                  {c.date} · {c.entityType}
                </p>
                <p className="text-app-text/60">
                  Vinner: {c.resolution === 'cloud' ? 'sky' : 'lokal'} · {c.cloudSummary} (sky) / {c.localSummary} (lokal)
                </p>
              </div>
            ))}
          </div>
          <button
            onClick={async () => {
              await clearConflicts();
              await refresh();
            }}
            className="btn-ghost mt-2 w-full"
          >
            Fjern konfliktlogg
          </button>
        </Card>
      )}

      <Card>
        <CardTitle>Utseende</CardTitle>
        <button onClick={toggleTheme} className="btn-ghost w-full">
          {theme === 'dark' ? '☀️ Bytt til lyst tema' : '🌙 Bytt til mørkt tema'}
        </button>
      </Card>

      <SharePanel data={v2Data} categories={categories} onFlash={flash} />

      <Card>
        <CardTitle>Data og sikkerhetskopi</CardTitle>
        <p className="mb-3 text-sm text-app-text/65">
          {sessionCount} økter og {dailyCount} dagsregistreringer lokalt. Last ned backup jevnlig – spesielt før du bytter telefon.
        </p>
        <div className="space-y-2">
          <button onClick={doExportBackup} className="btn-primary w-full">
            ⬆️ Last ned backup (JSON, lokalt)
          </button>
          <button onClick={doExportCsv} className="btn-ghost w-full">
            ⬆️ Eksporter til CSV (Excel)
          </button>
          <button onClick={doExportCloud} className="btn-ghost w-full" disabled={busy}>
            ☁️ Eksporter alle data fra skyen (JSON)
          </button>
          <button onClick={() => fileRef.current?.click()} className="btn-ghost w-full">
            ⬆️ Importer backup (JSON)
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={doImport}
          />
        </div>
        <p className="mt-3 text-xs text-app-text/50">
          Støtter v4-backups og eldre v1–v3-backups (splittes automatisk etter migreringsreglene).
        </p>
        <p className="mt-1.5 text-xs text-app-text/50">
          Merk: CSV- og JSON-eksporter inneholder trenings- og helseopplysninger — oppbevar filene trygt og bruk «Del med trener / fysioterapeut» over for delt visning.
        </p>
      </Card>

      <Card>
        <CardTitle className="text-app-pain-soft">Faresone</CardTitle>
        {confirmWipe ? (
          <div className="space-y-2">
            <p className="text-sm text-app-text/75">
              Sletter <strong>lokale</strong> data på denne enheten. Data i skyen beholdes
              (lastes ned igjen ved neste synk).
            </p>
            <div className="flex gap-2">
              <button onClick={wipeLocal} className="btn-ghost flex-1 border-app-pain-soft/60 text-app-pain-soft">
                Ja, slett lokalt
              </button>
              <button onClick={() => setConfirmWipe(false)} className="btn-ghost flex-1">
                Avbryt
              </button>
            </div>
          </div>
        ) : confirmCloudWipe ? (
          <div className="space-y-2">
            <p className="text-sm text-app-text/75">
              Dette sletter <strong>alle v2-data permanent</strong> — både lokalt og i skyen
              (økter, skader, dagsregistreringer og kategorier). Kan ikke angres.
              Gamle <code>day_entries</code>-data i arkivet beholdes.
            </p>
            <div className="flex gap-2">
              <button onClick={wipeCloud} className="btn-ghost flex-1 border-app-pain-soft/60 text-app-pain-soft" disabled={busy}>
                Ja, slett alt overalt
              </button>
              <button onClick={() => setConfirmCloudWipe(false)} className="btn-ghost flex-1">
                Avbryt
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <button
              onClick={() => setConfirmWipe(true)}
              className="btn-ghost w-full border-app-pain-soft/40 text-app-pain-soft"
            >
              🗑️ Slett lokale data (denne enheten)
            </button>
            <button
              onClick={() => setConfirmCloudWipe(true)}
              className="btn-ghost w-full border-app-pain-soft/60 text-app-pain-soft"
            >
              ☁️🗑️ Slett ALLE v2-data (lokalt + sky)
            </button>
          </div>
        )}
      </Card>

      {msg && <p className="pb-2 text-center text-sm font-medium text-app-gold">{msg}</p>}

      <p className="pb-2 text-center text-[10px] text-app-text/30">
        Belast · sist oppdatert {formatBuildTime(__BUILD_TIME__)}
      </p>
    </div>
  );
}
