import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/archivo-black/400.css';
import '@fontsource/montserrat/400.css';
import '@fontsource/montserrat/500.css';
import '@fontsource/montserrat/600.css';
import '@fontsource/montserrat/700.css';
import App from './App';
import { initDatabase } from './lib/db';
import './index.css';

async function bootstrap(): Promise<void> {
  const rootEl = document.getElementById('root')!;
  try {
    await initDatabase();
  } catch (e) {
    console.error('[belast] Kunne ikke åpne lokal database:', e);
    ReactDOM.createRoot(rootEl).render(
      <div className="flex min-h-dvh items-center justify-center p-6 text-center">
        <div className="card max-w-sm space-y-3 p-6">
          <h1 className="font-display text-lg uppercase text-app-gold">
            Kunne ikke åpne lokal lagring
          </h1>
          <p className="text-sm text-app-text/75">
            Lukk eventuelle andre faner med Belast og last siden på nytt. Hvis feilen fortsetter,
            tøm nettsteddata i nettleseren og logg inn på nytt.
          </p>
        </div>
      </div>
    );
    return;
  }

  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void bootstrap();
