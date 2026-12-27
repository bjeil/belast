import { useEffect, useRef, useState } from 'react';
import {
  clearAllV2Data,
  clearConflicts,
  getAllV2Data,
  getConflicts,
  getSettings,
  importBackupBulk,
  saveSettings,
  type ConflictRow
} from '../lib/db';
import {
  clearAllCategories,
  getAllCategories,
  saveCategoryRow,
  seedDefaultCategories
} from '../lib/categories';
import { getPlayerName, updatePassword, updatePlayerName } from '../lib/auth';
import { deriveMissingStartDate } from '../lib/completeness';
import { exportBackup, exportCsv, parseBackup } from '../lib/export';
import { formatBuildTime } from '../lib/dates';
import { syncManager, type SyncState } from '../lib/sync';
import { Card, CardTitle } from '../components/ui';
import type { AppSettings, Category, V2Data } from '../lib/types';
import CategoriesEditor from './CategoriesEditor';
import SharePanel from './SharePanel';

interface SettingsProps {
  onThemeChanged: () => void;
  onPlayerNameChanged?: () => void;
  refreshKey?: number;
  focusSection?: 'share';
  onFocusHandled?: () => void;
}

export default function Settings({
  onThemeChanged,
  onPlayerNameChanged,
  refreshKey = 0,
  focusSection,
  onFocusHandled
}: SettingsProps) {
  const [msg, setMsg] = useState('');
  const [settings, setSettings] = useState<AppSettings>({ theme: 'dark' });
  const [v2Data, setV2Data] = useState<V2Data>({ sessions: [], injuries: [], dailyEntries: [] });
  const [categories, setCategories] = useState<Category[]>([]);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmCloudWipe, setConfirmCloudWipe] = useState(false);
  const [confirmFullGdprWipe, setConfirmFullGdprWipe] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictRow[]>([]);
  const [syncState, setSyncState] = useState<SyncState>(syncManager.getState());
  const [busy, setBusy] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [accountMsg, setAccountMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const shareSectionRef = useRef<HTMLDivElement>(null);

  const sessionCount = v2Data.sessions.length;
  const dailyCount = v2Data.dailyEntries.length;
  const derivedStartDate = deriveMissingStartDate(v2Data, settings.missingDayStartDate);

  const refresh = async () => {
    const [data, cats, loadedSettings, conflictRows] = await Promise.all([
      getAllV2Data(),
      getAllCategories(),
      getSettings(),
      getConflicts()
    ]);
    setV2Data(data);
    setCategories(cats);
    setSettings(loadedSettings);
    setConflicts(conflictRows);
  };

  useEffect(() => {
    void refresh();
  }, [refreshKey]);

  useEffect(() => {
    void getPlayerName().then(setProfileName);
    const unsub = syncManager.subscribe(setSyncState);
    return unsub;
  }, []);

  useEffect(() => {
    if (focusSection === 'share' && shareSectionRef.current) {
      shareSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      onFocusHandled?.();
    }
  }, [focusSection, onFocusHandled]);

  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(''), 3500);
  };

  const flashAccount = (m: string) => {
    setAccountMsg(m);
    setTimeout(() => setAccountMsg(''), 3500);
  };

  const toggleTheme = async () => {
    const next: AppSettings = { ...settings, theme: settings.theme === 'dark' ? 'light' : 'dark' };
    setSettings(next);
    await saveSettings(next);
    onThemeChanged();
  };

  const saveMissingStartDate = async (value: string) => {
    const next: AppSettings = {
      ...settings,
      missingDayStartDate: value || undefined
    };
    setSettings(next);
    await saveSettings(next);
    flash(value ? `Startdato satt til ${value} ✔` : 'Startdato tilbakestilt til første loggede dag ✔');
  };

  const handleSaveProfileName = async () => {
    setBusy(true);
    try {
      await updatePlayerName(profileName);
      onPlayerNameChanged?.();
      flashAccount('Visningsnavn oppdatert ✔');
    } catch (e) {
      flashAccount(e instanceof Error ? e.message : 'Kunne ikke oppdatere navn');
    }
    setBusy(false);
  };

  const handleChangePassword = async () => {
    if (newPassword.length < 8) {
      flashAccount('Passordet må være minst 8 tegn.');
      return;
    }
    if (newPassword !== newPasswordConfirm) {
      flashAccount('Passordene er ikke like.');
      return;
    }
    setBusy(true);
    try {
      await updatePassword(newPassword);
      setNewPassword('');
      setNewPasswordConfirm('');
      flashAccount('Passord oppdatert ✔');
    } catch (e) {
      flashAccount(e instanceof Error ? e.message : 'Kunne ikke endre passord');
    }
    setBusy(false);
  };

  const doExportBackup = async () => {
    const [data, cats] = await Promise.all([getAllV2Data(), getAllCategories()]);
    exportBackup(data, cats);
    flash('Backup lastet ned ✔');
  };

  const doExportCsv = async () => {
    const [data, cats] = await Promise.all([getAllV2Data(), getAllCategories()]);
    exportCsv(data, cats);
    flash('CSV lastet ned ✔');
  };

  const doExportCloud = async () => {
    setBusy(true);
    try {
      const { sessions, injuries, dailyEntries, categories: cloudCats } =
        await syncManager.exportCloudData();
      exportBackup({ sessions, injuries, dailyEntries }, cloudCats);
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
      await importBackupBulk({
        sessions: backup.sessions,
        injuries: backup.injuries,
        dailyEntries: backup.dailyEntries
      });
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
    } catch (err) {
      flash(
        err instanceof Error
          ? `Kunne ikke importere: ${err.message}`
          : 'Kunne ikke lese backup-filen. Sjekk at det er riktig fil.'
      );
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

  const wipeCloudV2 = async () => {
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

  const wipeCloudAllGdpr = async () => {
    setBusy(true);
    try {
      await syncManager.deleteAllCloudDataIncludingArchive();
      await clearAllV2Data();
      await clearAllCategories();
      await seedDefaultCategories();
      await refresh();
      setConfirmFullGdprWipe(false);
      flash('Alle data (inkl. gammelt arkiv og historikk) er slettet permanent ✔');
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Full sletting i sky feilet');
    }
    setBusy(false);
  };

  const lastSyncText = syncState.lastSyncAt
    ? new Date(syncState.lastSyncAt).toLocaleString('nb-NO')
    : 'Aldri';

  return (
    <div className="space-y-4">
      <CategoriesEditor />

      <Card className="no-print">
        <CardTitle>Konto og profil</CardTitle>
        <div className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="settings-player-name"
              className="block text-xs font-semibold uppercase tracking-wider text-app-text/60"
            >
              Visningsnavn (spiller)
            </label>
            <div className="flex gap-2">
              <input
                id="settings-player-name"
                type="text"
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="F.eks. Ola"
                className="input-field flex-1 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => void handleSaveProfileName()}
                disabled={busy}
                className="btn-ghost px-3 py-2 text-sm"
              >
                Lagre
              </button>
            </div>
          </div>

          <div className="space-y-2 border-t border-app-border/10 pt-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-app-text/60">
              Endre passord
            </p>
            <input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Nytt passord (minst 8 tegn)"
              aria-label="Nytt passord"
              className="input-field py-2 text-sm"
            />
            <input
              type="password"
              autoComplete="new-password"
              value={newPasswordConfirm}
              onChange={(e) => setNewPasswordConfirm(e.target.value)}
              placeholder="Bekreft nytt passord"
              aria-label="Bekreft nytt passord"
              className="input-field py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => void handleChangePassword()}
              disabled={busy || !newPassword}
              className="btn-ghost w-full text-sm"
            >
              Oppdater passord
            </button>
          </div>
          {accountMsg && <p className="text-xs font-medium text-app-gold">{accountMsg}</p>}
        </div>
      </Card>

      <Card className="no-print">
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
        <Card className="no-print">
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

      <Card className="no-print">
        <CardTitle>Utseende og kalender</CardTitle>
        <div className="space-y-4">
          <button onClick={toggleTheme} className="btn-ghost w-full">
            {settings.theme === 'dark' ? '☀️ Bytt til lyst tema' : '🌙 Bytt til mørkt tema'}
          </button>
          <div className="border-t border-app-border/10 pt-3">
            <label
              htmlFor="missing-start-date"
              className="mb-1 block text-xs font-semibold uppercase tracking-wider text-app-text/60"
            >
              Startdato for manglende dager
            </label>
            <div className="flex items-center gap-2">
              <input
                id="missing-start-date"
                type="date"
                value={settings.missingDayStartDate ?? ''}
                onChange={(e) => void saveMissingStartDate(e.target.value)}
                className="input-field flex-1 py-2 text-sm"
              />
              {settings.missingDayStartDate && (
                <button
                  type="button"
                  onClick={() => void saveMissingStartDate('')}
                  className="btn-ghost px-3 py-2 text-xs"
                >
                  Auto
                </button>
              )}
            </div>
            <p className="mt-1 text-[11px] text-app-text/50">
              {settings.missingDayStartDate
                ? `Bruker valgt startdato (${settings.missingDayStartDate}).`
                : derivedStartDate
                  ? `Automatisk: første loggede dag (${derivedStartDate}).`
                  : 'Automatisk: ingen dager markeres som manglende før første registrering.'}
            </p>
          </div>
        </div>
      </Card>

      <div ref={shareSectionRef} id="share-panel">
        <SharePanel data={v2Data} categories={categories} onFlash={flash} />
      </div>

      <Card className="no-print">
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
          Støtter v4-backups og eldre v1–v3-backups (valideres og splittes deterministisk uten duplikater).
        </p>
        <p className="mt-1.5 text-xs text-app-text/50">
          Merk: CSV- og JSON-eksporter inneholder trenings- og helseopplysninger — oppbevar filene trygt og bruk «Del med trener / fysioterapeut» over for delt visning.
        </p>
      </Card>

      <Card className="no-print">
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
              <button onClick={wipeCloudV2} className="btn-ghost flex-1 border-app-pain-soft/60 text-app-pain-soft" disabled={busy}>
                Ja, slett v2-data
              </button>
              <button onClick={() => setConfirmCloudWipe(false)} className="btn-ghost flex-1">
                Avbryt
              </button>
            </div>
          </div>
        ) : confirmFullGdprWipe ? (
          <div className="space-y-2">
            <p className="text-sm text-app-text/75">
              <strong>GDPR art. 17:</strong> Dette sletter <strong>ALT permanent</strong> i skyen
              og lokalt — inkludert gammelt <code>day_entries</code>-arkiv, <code>week_plans</code>{' '}
              og all historikk. Kan ikke angres.
            </p>
            <div className="flex gap-2">
              <button onClick={wipeCloudAllGdpr} className="btn-ghost flex-1 border-app-pain-soft/60 bg-app-pain-soft/15 text-app-pain-soft" disabled={busy}>
                Ja, slett alt (GDPR)
              </button>
              <button onClick={() => setConfirmFullGdprWipe(false)} className="btn-ghost flex-1">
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
              ☁️🗑️ Slett v2-data (behold v1-arkiv)
            </button>
            <button
              onClick={() => setConfirmFullGdprWipe(true)}
              className="btn-ghost w-full border-app-pain-soft text-app-pain-soft"
            >
              ⚠️ Slett ALLE data inkl. arkiv (GDPR)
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
