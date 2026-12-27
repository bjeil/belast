import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import Login from './features/Login';
import Home from './features/Home';
import Log from './features/Log';
import Stats from './features/Stats';
import Settings from './features/Settings';
import { isLoggedIn, logout, onAuthChange, getPlayerName } from './lib/auth';
import { getSettings } from './lib/db';
import { seedDefaultCategories } from './lib/categories';
import { syncManager, type SyncState } from './lib/sync';
import { BelastLogo } from './components/BelastLogo';

type Tab = 'home' | 'log' | 'stats' | 'settings';

function SyncIndicator({ state }: { state: SyncState }) {
  const [open, setOpen] = useState(false);
  const pending = state.pendingPush > 0 && state.status !== 'syncing';
  const map: Record<SyncState['status'], { icon: string; text: string; cls: string }> = {
    idle: {
      icon: pending ? '⏳' : '☁️',
      text: pending ? `Venter på synk (${state.pendingPush})` : 'Synkronisert',
      cls: pending ? 'text-app-gold' : 'text-emerald-500 dark:text-emerald-400'
    },
    syncing: { icon: '🔄', text: 'Synkroniserer …', cls: 'text-app-gold animate-pulse' },
    error: { icon: '⚠️', text: 'Synkfeil — lokal data er trygg', cls: 'text-app-pain-soft' },
    offline: { icon: '📴', text: 'Offline — endringer lagres lokalt', cls: 'text-app-text/60' }
  };
  const s = map[state.status];
  const lastSyncText = state.lastSyncAt
    ? new Date(state.lastSyncAt).toLocaleString('nb-NO')
    : 'aldri';

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Synkroniseringsstatus: ${s.text}`}
        className={`rounded-md px-1.5 py-0.5 text-[11px] hover:bg-app-hover/10 ${s.cls}`}
      >
        <span aria-hidden="true">{s.icon}</span> {s.text}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Synkroniseringsdetaljer"
          className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-xl border border-app-border/20 bg-app-surface p-3 text-left text-xs shadow-xl"
        >
          <p className="font-semibold text-app-text">{s.text}</p>
          <p className="mt-1 text-app-text/65">Sist synk: {lastSyncText}</p>
          {pending && (
            <p className="mt-0.5 text-app-gold">
              {state.pendingPush} endring(er) venter på synk
            </p>
          )}
          {state.lastError && (
            <p className="mt-1 break-words text-app-pain-soft">{state.lastError}</p>
          )}
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                void syncManager.sync();
              }}
              className="btn-ghost flex-1 px-2 py-1 text-xs"
            >
              Synkroniser nå
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="btn-ghost px-2 py-1 text-xs"
            >
              Lukk
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const [logDate, setLogDate] = useState<string | undefined>(undefined);
  const [settingsFocus, setSettingsFocus] = useState<'share' | undefined>(undefined);
  const [refreshKey, setRefreshKey] = useState(0);
  const [playerName, setPlayerName] = useState('');
  const [lightMode, setLightMode] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>(syncManager.getState());
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const prevDataVersionRef = useRef<number>(syncManager.getState().dataVersion);

  const bump = useCallback(() => setRefreshKey((k) => k + 1), []);

  const navigate = useCallback((nextTab: Tab, date?: string) => {
    if (nextTab === 'log') {
      setLogDate(date);
    }
    if (nextTab !== 'settings') {
      setSettingsFocus(undefined);
    }
    setTab(nextTab);
  }, []);

  const openShareInSettings = useCallback(() => {
    setSettingsFocus('share');
    setTab('settings');
  }, []);

  const refreshPlayerName = useCallback(async () => {
    setPlayerName(await getPlayerName());
  }, []);

  const startSessionSync = useCallback(async () => {
    if (!syncManager.isInitialized()) {
      await syncManager.init();
    }
    await syncManager.sync();
    await refreshPlayerName();
  }, [refreshPlayerName]);

  useEffect(() => {
    if (import.meta.env.PROD) {
      updateSwRef.current = registerSW({
        onNeedRefresh() {
          setUpdateAvailable(true);
        }
      });
    }
  }, []);

  useEffect(() => {
    isLoggedIn().then(async (ok) => {
      setAuthed(ok);
      if (ok) {
        void startSessionSync();
      }
    });
    getSettings().then((s) => setLightMode(s.theme === 'light'));
    // Seed standardkategorier lokalt med dirty:false (overskriver aldri skyen)
    void seedDefaultCategories();

    const unsubSync = syncManager.subscribe((s) => {
      setSyncState(s);
      if (s.dataVersion !== prevDataVersionRef.current) {
        prevDataVersionRef.current = s.dataVersion;
        bump();
      }
    });

    const unsubAuth = onAuthChange((loggedIn) => {
      setAuthed(loggedIn);
      if (loggedIn) {
        void startSessionSync();
      } else {
        syncManager.destroy();
      }
    });

    return () => {
      unsubSync();
      unsubAuth();
    };
  }, [bump, startSessionSync]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', !lightMode);
    document.documentElement.classList.toggle('light', lightMode);
  }, [lightMode]);

  if (authed === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="h-12 w-12 animate-spin rounded-full border-4 border-app-gold border-t-transparent" />
      </div>
    );
  }

  if (!authed) {
    return <Login onSuccess={() => setAuthed(true)} />;
  }

  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: 'home', label: 'Hjem', icon: '🏠' },
    { id: 'log', label: 'Loggfør', icon: '📝' },
    { id: 'stats', label: 'Statistikk', icon: '📊' },
    { id: 'settings', label: 'Innstillinger', icon: '⚙️' }
  ];

  return (
    <div className="mx-auto min-h-dvh max-w-lg pb-28 print:pb-4">
      <header className="no-print sticky top-0 z-20 border-b border-app-border/15 bg-app-bg/90 px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] backdrop-blur-md">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BelastLogo className="h-9 w-9 shrink-0" />
            <div>
              <h1 className="font-display text-base tracking-wide text-app-text">
                BELAST
              </h1>
              {playerName && (
                <p className="text-xs text-app-gold">{playerName}</p>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <SyncIndicator state={syncState} />
            <button
              type="button"
              onClick={async () => {
                await logout();
                setAuthed(false);
              }}
              className="rounded-lg border border-app-border/20 px-3 py-1.5 text-xs font-medium text-app-text/80 hover:bg-app-hover/10"
            >
              Logg ut
            </button>
          </div>
        </div>
      </header>

      {updateAvailable && (
        <div
          role="status"
          className="no-print mx-4 mt-3 flex items-center justify-between gap-2 rounded-xl border border-app-gold/40 bg-app-gold/15 px-3 py-2 text-xs text-app-text"
        >
          <span>Ny versjon av Belast er klar.</span>
          <button
            type="button"
            onClick={() => void updateSwRef.current?.(true)}
            className="btn-primary px-3 py-1 text-xs"
          >
            Oppdater nå
          </button>
        </div>
      )}

      <main className="px-4 pt-4">
        {tab === 'home' && (
          <Home onNavigate={navigate} playerName={playerName} refreshKey={refreshKey} />
        )}
        {tab === 'log' && (
          <Log onSaved={bump} initialDate={logDate} refreshKey={refreshKey} />
        )}
        {tab === 'stats' && (
          <Stats refreshKey={refreshKey} onOpenShare={openShareInSettings} />
        )}
        {tab === 'settings' && (
          <Settings
            refreshKey={refreshKey}
            focusSection={settingsFocus}
            onFocusHandled={() => setSettingsFocus(undefined)}
            onPlayerNameChanged={() => void refreshPlayerName()}
            onThemeChanged={async () => {
              const s = await getSettings();
              setLightMode(s.theme === 'light');
            }}
          />
        )}
      </main>

      <nav
        aria-label="Hovedmeny"
        className="no-print fixed bottom-0 left-0 right-0 z-20 border-t border-app-border/15 bg-app-bg/95 backdrop-blur-md"
      >
        <div className="mx-auto flex max-w-lg items-stretch justify-around px-2 pb-[calc(env(safe-area-inset-bottom)+8px)] pt-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === 'log') setLogDate(undefined);
                if (t.id !== 'settings') setSettingsFocus(undefined);
                setTab(t.id);
              }}
              aria-current={tab === t.id ? 'page' : undefined}
              className={`flex flex-1 flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                tab === t.id ? 'text-app-gold' : 'text-app-text/55 hover:text-app-text/80'
              }`}
            >
              <span className="text-lg leading-none" aria-hidden="true">
                {t.icon}
              </span>
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
