# Belast 🛡️⚽

Loggfør treningshverdagen
(mørk marineblå `#132436`, gull `#DBC067`, hvit og rød `#72121C` til varsler).

## Hva appen gjør

**Loggføring (v2 – separate seksjoner og etterregistrering)**
- **Økter**: logg én eller flere individuelle økter per dag med type trening, **RPE 1–10**,
  varighet (`30 / 60 / 90 / 120 min` hurtigtaster eller fri inntasting `1–360 min`) og valgfritt notat.
  Eksisterende økter kan redigeres og slettes (inkludert økter med utgåtte kategorier), og nylige
  økter kan gjentas med ett trykk. Siste valgte varighet huskes per aktivitetstype.
- **Hviledag**: gjensidig utelukkende med økter (kan ikke velges hvis dagen har økter;
  legger du til en økt på en hviledag, fjernes hviledag automatisk)
- **Skader og vondter**: egen seksjon for flere kroppsdeler per dag (smertenivå 1–10 + kommentar),
  med 1-trykks videreføring fra gårsdagens registrerte skader
- **Daglig logging** (nederst): **søvnkvalitet 1–10**, **søvnlengde 0–12 hele timer** (med hurtigvalg `6–10 t`),
  **næringskvalitet 1–10** og daglig kommentar. Ulagrede endringer beskyttes mot overskriving ved synk.
- **Månedskalender**:
  - Grønn (svart tekst): fullført dag (søvnkvalitet + næring + minst én økt eller hviledag;
    fra og med **26.12.26** kreves også **søvnlengde i timer**)
  - Oker (mørk gul): ufullstendig logging (med oversikt over hva som mangler på valgt dag)
  - Mørk oransje: tidligere dag uten data (fra første loggede dag, eller egendefinert startdato i Innstillinger)
  - Rød ramme: dag med registrert skade/smerte
  - Fremtidige dager er låst og «I dag»-knapp hopper raskt tilbake
- **Kategoriene er brukerstyrte**: legg til, gi nytt navn, endre rekkefølge eller fjern verdier for
  «type trening» og «smertested» under Innstillinger → Kategorier

**Hjem (Goldilocks-oversikt)**
- **Mangler / ufullstendig logging**: direkte lenker til Loggfør for nylige dager som mangler data
- **Beredskap og restitusjon** øverst: kompakt rød/gul/grønn-stripe for søvnkvalitet **og** søvnlengde (7 d),
  næring (7 d), smerte (7 d) og rullerende ACWR, samlet til én anbefaling (**Nivå 1 / Nivå 2**) med
  forklaring av årsaker og terskler
- **Ukentlig belastning og ACWR** (siste 8 uker): ukentlig intern belastning
  (`sum av øktenes sRPE = RPE × minutter`, i AU) mot 4-ukers rullerende kronisk snitt,
  med skyggelagte ACWR-soner (0,8–1,3 grønn, 1,3–1,5 gul advarsel, ≥ 1,5 rød) og tydelig markering
  av pågående uke
- **RPE-trend per økttype**: filtrerbar trend over individuelle økter for å fange opp
  skjult tretthet eller positiv adaptasjon

**Statistikk**
- **Loggtabell**: knapp øverst viser en kompakt mobiltilpasset tabell over alle datoer de siste **90 dagene** –
  dato, ukedag (man–søn), treningstid (t) / hvile, vektet RPE, søvn, næring og smerte
- **Deling & PDF**: snarvei til «Del med trener / fysio» og utskrift/PDF-visning (`@media print`, uten kontodata)
- **Nøkkelkort**: fullførte dager (totalt), loggestreak og timer trent siste 7 dager
- **Tidsromvelger** (`30 d / 90 d / Alle`) for grafer, aktivitetssammendrag og skadetrender
- **Separate diagrammer**: vektet RPE + varighet (min), søvnkvalitet + søvnlengde (t) og næringskvalitet
- **Detaljerte nedbrytninger**: 12-ukers belastning/ACWR med ukeoversikt, **Monotoni og stress (7 d)**,
  RPE-trend og tabell per økttype, beredskapsstatus, **Skade- og smertetrend** over tid og smerte per kroppsdel

**Utseende og konto**
- **Mørkt tema** eller **lyst tema** – byttes under Innstillinger → Utseende og kalender
- **Konto og profil**: endre visningsnavn (`player_name`) og passord direkte i Innstillinger
- **Offline PWA**: skrifttyper (`Archivo Black`, `Montserrat`) er inkludert lokalt, og en varsellinje
  tilbyr oppdatering med ett trykk når en ny versjon er klar

**Data, personvern og sky-sync**
- Data lagres **lokalt** i nettleseren (IndexedDB `belast_v2`) – appen fungerer offline
- Data **synkroniseres til Supabase** (sky) i skjemaet `belast` (tabellene `sessions`, `injuries`,
  `daily_entries`, `categories` og `*_history`)
- Innlogging via Supabase Auth med delt brukernavn/passord
- Første gangs samtykke til lagring av data vises ved første innlogging (GDPR)
- Eksport og deling: validert **JSON-backup** (v4, pluss deterministisk import av v1–v3),
  **CSV** (Excel, med egne `Dag`/`Økt`/`Skade`-rader og formel-sikring),
  **JSON-eksport av alle data fra skyen**, **utskrift / PDF**, og **Del med trener / fysioterapeut**
  (`.xlsx` full/forenklet, CSV, JSON eller ren tekst via telefonens delingsmeny)
- Sletting: slett lokale data, slett v2-data i skyen (beholder v1-arkiv), eller **full GDPR art. 17-sletting**
  av absolutt alle tabeller og historikk (`delete_all_my_data()`)

## Innlogging

Innloggingen går via Supabase Auth med delt brukernavn og passord (oppbevares utenfor repoet).
Internt mappes `<brukernavn>` til e-posten `<brukernavn>@belast.app` (se `src/lib/supabase.ts`).
Visningsnavn (`player_name`) og passord kan oppdateres direkte under **Innstillinger → Konto og profil**.

## Supabase-oppsett (gjøres én gang)

1. Opprett prosjekt på [supabase.com](https://supabase.com)
2. Kjør SQL-skriptet `supabase/schema.sql` i **SQL Editor** (lager skjemaet `belast`
   med både v1- og v2-tabeller, historikk, triggere, innstrammede RLS-policyer, realtime og slettefunksjoner)
3. Gå til **Project Settings → API → "Exposed schemas"** og legg til `belast`
4. Gå til **Authentication → Providers → Email** og **fjern haken for "Confirm email"**
5. Gå til **Authentication → Users → Add user**:
   - Email: `<brukernavn>@belast.app`
   - Password: `<velg et sterkt passord>`
   - Kryss av for **"Auto Confirm User"**
6. (Valgfritt) Overstyr Supabase-prosjekt med miljøvariabler:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   Hvis ikke satt, faller `src/lib/supabase.ts` tilbake til standardprosjektet.

> Anon-nøkkelen er offentlig ved design – all databeskyttelse skjer via
> Row Level Security (RLS) for `authenticated`, slik at brukere kun ser egne data.

## Migrasjoner (eksisterende database)

Kjør kun migrasjoner som ikke allerede er kjørt i Supabase Dashboard → **SQL Editor**:

- `supabase/migrations/001_add_sleep_nutrition.sql` – søvn/næring på legacy `day_entries`
- `supabase/migrations/002_add_history_scd2.sql` – SCD2-historikktabeller
- `supabase/migrations/003_rest_day_load_null.sql` – tillater `load = null` på hviledager
- `supabase/migrations/004_move_to_belast_schema.sql` – flytter tabeller til skjemaet `belast`
- `supabase/migrations/005_v2_tables.sql` – oppretter v2-tabellene (`sessions`, `injuries`, `daily_entries` + `*_history`), triggere, RLS og `delete_all_my_v2_data()`
- `supabase/migrations/006_migrate_day_entries_to_v2.sql` – deterministisk migrering fra `day_entries` til v2-tabellene
- `supabase/migrations/007_security_and_gdpr_hardening.sql` – fjerner `anon`-rettigheter og usikre historikk-policyer, strammer inn legacy RLS og oppdaterer `delete_all_my_data()` til full GDPR-sletting på tvers av både v1 og v2

## Komme i gang

```bash
npm install
npm run dev      # utviklingsserver
npm run lint     # ESLint
npm test         # enhetstester (Vitest)
npm run build    # TypeScript-sjekk + produksjonsbygg i dist/
npm run preview  # forhåndsvisning av bygget
```

## Hosting (GitHub Pages)

Appen hostes automatisk på **GitHub Pages** ved hver push til `main`:

- URL: `https://bjeil.github.io/belast/`
- Workflow: `.github/workflows/deploy-pages.yml` (bygg + deploy)
- CI kjører tester og bygg ved hver push/PR: `.github/workflows/ci.yml`

## Feilsøking

**Appen kjører en gammel versjon (PWA)?**
Når en ny versjon er tilgjengelig vises en banner øverst med **«Oppdater nå»**. Hvis den ikke vises,
lukk alle faner og last siden på nytt.

**Synk-feil?** Trykk på synk-indikatoren øverst til høyre for å se siste synktid, ventende endringer,
feilmelding og knapp for å synkronisere på nytt.

## Teknologi

React 18 + TypeScript + Vite + Tailwind CSS, Dexie (IndexedDB), Recharts (grafer),
date-fns (norsk locale), `@fontsource` (selvhostede skrifttyper), vite-plugin-pwa, Vitest,
ESLint, Supabase (auth + Postgres + realtime).
