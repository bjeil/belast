-- ============================================================================
-- Belast – Supabase database schema
-- Kjør dette i Supabase Dashboard → SQL Editor (én gang)
--
-- Alle objekter ligger i skjemaet `belast` (ikke public), slik at flere apper
-- kan dele samme Supabase-prosjekt. Appen peker på skjemaet via db.schema
-- (src/lib/supabase.ts). Etter kjøring, manuelt: Project Settings → API →
-- "Exposed schemas" → legg til `belast`.
-- ============================================================================

-- 0. Skjema + tilganger for PostgREST (kun authenticated / service_role — aldri anon)
create schema if not exists belast;
grant usage on schema belast to authenticated, service_role;
revoke all on all tables in schema belast from anon;
revoke all on all functions in schema belast from anon;
grant select, insert, update, delete on all tables in schema belast to authenticated;
alter default privileges in schema belast
  revoke select, insert, update, delete on tables from anon;
alter default privileges in schema belast
  revoke execute on functions from anon;
alter default privileges in schema belast
  grant select, insert, update, delete on tables to authenticated;

-- 1. Hovedtabell: én rad per dag per bruker.
--    Appen forholder seg kun til denne "aktive" tabellen.
--    valid_from + day_entries_history gir SCD2-historikk (se nedenfor).
create table if not exists belast.day_entries (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  date          date not null,
  activities    text[] not null default '{}',
  load          int  check (load is null or load between 1 and 10), -- NULL = ingen belastning (f.eks. hviledag)
  duration_min  int,
  sleep_score   int check (sleep_score between 1 and 10),
  nutrition_score int check (nutrition_score between 1 and 10),
  note          text,
  pains         jsonb not null default '[]',
  updated_at    timestamptz not null default now(),
  deleted       boolean not null default false,
  valid_from    timestamptz not null,
  unique (user_id, date)
);

-- Indeks for raske oppslag
create index if not exists day_entries_user_date_idx on belast.day_entries (user_id, date);

-- 2. Dimensjonstabell: brukerstyrte kategorier (type trening / smertested).
--    Aktivitetstyper og kroppsdeler i day_entries refererer til `key` her.
--    Inaktive rader (active = false) beholdes slik at historikk ikke mister etiketter.
create table if not exists belast.categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  kind        text not null check (kind in ('activity', 'body_part')),
  key         text not null,
  label       text not null,
  sort_order  int  not null default 0,
  active      boolean not null default true,
  updated_at  timestamptz not null default now(),
  valid_from  timestamptz not null,
  unique (user_id, kind, key)
);

create index if not exists categories_user_kind_idx on belast.categories (user_id, kind);

-- Seed standardkategorier for eksisterende brukere (én gang).
-- Kjører bare for brukere som ikke allerede har kategorier.
do $$
declare
  u record;
  defaults_activity text[][] := array[
    array['kamp_akademi', 'Kamp – akademi', '10'],
    array['trening_akademi', 'Trening – akademi', '20'],
    array['kamp_hana', 'Kamp – Hana', '30'],
    array['trening_hana', 'Trening – Hana', '40'],
    array['egentrening', 'Egentrening', '50'],
    array['styrketrening', 'Styrketrening', '60'],
    array['gym', 'Gym', '70'],
    array['annet', 'Annet', '999']
  ];
  defaults_body_part text[][] := array[
    array['rygg', 'Rygg', '10'],
    array['hofte', 'Hofte', '20'],
    array['lar', 'Lår', '30'],
    array['kne', 'Kne', '40'],
    array['legg', 'Legg', '50'],
    array['fot', 'Fot', '60'],
    array['annet', 'Annet', '70']
  ];
  row_data text[];
begin
  for u in select id from auth.users loop
    if not exists (select 1 from belast.categories where user_id = u.id) then
      foreach row_data slice 1 in array defaults_activity loop
        insert into belast.categories (user_id, kind, key, label, sort_order, active, valid_from)
        values (u.id, 'activity', row_data[1], row_data[2], row_data[3]::int, true, now())
        on conflict (user_id, kind, key) do nothing;
      end loop;
      foreach row_data slice 1 in array defaults_body_part loop
        insert into belast.categories (user_id, kind, key, label, sort_order, active, valid_from)
        values (u.id, 'body_part', row_data[1], row_data[2], row_data[3]::int, true, now())
        on conflict (user_id, kind, key) do nothing;
      end loop;
    end if;
  end loop;
end $$;

-- 2b. Ukeplaner: én rad per plan per bruker (planlagt trening mandag–søndag).
--     Slettede planer beholdes som tombstones (deleted = true) slik at
--     sletting synkroniseres til andre enheter.
create table if not exists belast.week_plans (
  id          uuid primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null default '',
  favorite    boolean not null default false,
  days        jsonb not null default '[]',
  updated_at  timestamptz not null default now(),
  deleted     boolean not null default false,
  valid_from  timestamptz not null default now()
);

create index if not exists week_plans_user_idx on belast.week_plans (user_id);

-- 3. Row Level Security: brukere kan KUN se og endre egne rader
alter table belast.day_entries enable row level security;

drop policy if exists "Brukere ser egne rader" on belast.day_entries;
create policy "Brukere ser egne rader"
  on belast.day_entries for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere skriver egne rader" on belast.day_entries;
create policy "Brukere skriver egne rader"
  on belast.day_entries for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere oppdaterer egne rader" on belast.day_entries;
create policy "Brukere oppdaterer egne rader"
  on belast.day_entries for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere sletter egne rader" on belast.day_entries;
create policy "Brukere sletter egne rader"
  on belast.day_entries for delete to authenticated
  using ((select auth.uid()) = user_id);

-- RLS for kategorier (samme mønster)
alter table belast.categories enable row level security;

-- RLS for ukeplaner (samme mønster)
alter table belast.week_plans enable row level security;

drop policy if exists "Brukere ser egne planer" on belast.week_plans;
create policy "Brukere ser egne planer"
  on belast.week_plans for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere skriver egne planer" on belast.week_plans;
create policy "Brukere skriver egne planer"
  on belast.week_plans for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere oppdaterer egne planer" on belast.week_plans;
create policy "Brukere oppdaterer egne planer"
  on belast.week_plans for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere sletter egne planer" on belast.week_plans;
create policy "Brukere sletter egne planer"
  on belast.week_plans for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egne kategorier" on belast.categories;
create policy "Brukere ser egne kategorier"
  on belast.categories for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere skriver egne kategorier" on belast.categories;
create policy "Brukere skriver egne kategorier"
  on belast.categories for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere oppdaterer egne kategorier" on belast.categories;
create policy "Brukere oppdaterer egne kategorier"
  on belast.categories for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Brukere sletter egne kategorier" on belast.categories;
create policy "Brukere sletter egne kategorier"
  on belast.categories for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 4. Realtime: appen får beskjed når data endres på en annen enhet.
--    (Idempotent: sjekker først om tabellen allerede er med i publikasjonen,
--    ellers feiler `alter publication` ved gjentatt kjøring.)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'day_entries'
  ) then
    alter publication supabase_realtime add table belast.day_entries;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'categories'
  ) then
    alter publication supabase_realtime add table belast.categories;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'week_plans'
  ) then
    alter publication supabase_realtime add table belast.week_plans;
  end if;
end $$;

-- 5. SCD2-historikk: én historikktabell per aktiv tabell.
--    Appen skriver aldri til historikken — triggerne under gjør det automatisk
--    på INSERT/UPDATE/DELETE. Hver historikkrad er én versjon med
--    gyldighetsintervall [valid_from, valid_to).
create table if not exists belast.day_entries_history (
  hist_id     bigint generated always as identity primary key,
  id          uuid not null,
  user_id     uuid not null,
  date        date not null,
  activities  text[] not null,
  load        int, -- NULL = ingen belastning (f.eks. hviledag)
  duration_min  int,
  sleep_score   int,
  nutrition_score int,
  note        text,
  pains       jsonb not null,
  updated_at  timestamptz not null,
  deleted     boolean not null,
  valid_from  timestamptz not null,
  valid_to    timestamptz not null
);

create table if not exists belast.categories_history (
  hist_id     bigint generated always as identity primary key,
  id          uuid not null,
  user_id     uuid not null,
  kind        text not null,
  key         text not null,
  label       text not null,
  sort_order  int  not null,
  active      boolean not null,
  updated_at  timestamptz not null,
  valid_from  timestamptz not null,
  valid_to    timestamptz not null
);

create table if not exists belast.week_plans_history (
  hist_id     bigint generated always as identity primary key,
  id          uuid not null,
  user_id     uuid not null,
  name        text not null,
  favorite    boolean not null,
  days        jsonb not null,
  updated_at  timestamptz not null,
  deleted     boolean not null,
  valid_from  timestamptz not null,
  valid_to    timestamptz not null
);

create index if not exists day_entries_history_user_date_idx
  on belast.day_entries_history (user_id, date, valid_from);
create index if not exists categories_history_user_idx
  on belast.categories_history (user_id, kind, key, valid_from);
create index if not exists week_plans_history_user_idx
  on belast.week_plans_history (user_id, id, valid_from);

-- valid_from settes automatisk ved INSERT/UPDATE (default: updated_at)
create or replace function belast.set_valid_from()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.valid_from := coalesce(new.valid_from, new.updated_at, now());
  elsif tg_op = 'UPDATE' then
    if new.valid_from is null
       or (new.valid_from = old.valid_from and new.updated_at is distinct from old.updated_at) then
      new.valid_from := coalesce(new.updated_at, now());
    end if;
  end if;
  return new;
end $$;

drop trigger if exists day_entries_valid_from on belast.day_entries;
create trigger day_entries_valid_from
  before insert or update on belast.day_entries
  for each row execute function belast.set_valid_from();

drop trigger if exists categories_valid_from on belast.categories;
create trigger categories_valid_from
  before insert or update on belast.categories
  for each row execute function belast.set_valid_from();

drop trigger if exists week_plans_valid_from on belast.week_plans;
create trigger week_plans_valid_from
  before insert or update on belast.week_plans
  for each row execute function belast.set_valid_from();

-- Arkiver forrige versjon av raden i historikk ved UPDATE/DELETE.
-- (INSERT gir ingen historikkrad — første versjon arkiveres ved første endring.)
create or replace function belast.archive_row_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_valid_to timestamptz := case when tg_op = 'DELETE' then now() else coalesce(new.updated_at, now()) end;
begin
  if tg_op = 'INSERT' then return new; end if;

  if tg_table_name = 'day_entries' then
    insert into belast.day_entries_history
      (id, user_id, date, activities, load, duration_min, sleep_score,
       nutrition_score, note, pains, updated_at, deleted, valid_from, valid_to)
    values
      (old.id, old.user_id, old.date, old.activities, old.load, old.duration_min,
       old.sleep_score, old.nutrition_score, old.note, old.pains, old.updated_at,
       old.deleted, old.valid_from, v_valid_to);
  elsif tg_table_name = 'categories' then
    insert into belast.categories_history
      (id, user_id, kind, key, label, sort_order, active, updated_at, valid_from, valid_to)
    values
      (old.id, old.user_id, old.kind, old.key, old.label, old.sort_order,
       old.active, old.updated_at, old.valid_from, v_valid_to);
  elsif tg_table_name = 'week_plans' then
    insert into belast.week_plans_history
      (id, user_id, name, favorite, days, updated_at, deleted, valid_from, valid_to)
    values
      (old.id, old.user_id, old.name, old.favorite, old.days, old.updated_at,
       old.deleted, old.valid_from, v_valid_to);
  elsif tg_table_name = 'sessions' then
    insert into belast.sessions_history
      (id, user_id, date, activity, rpe, duration_min, note, updated_at, deleted, valid_from, valid_to)
    values
      (old.id, old.user_id, old.date, old.activity, old.rpe, old.duration_min,
       old.note, old.updated_at, old.deleted, old.valid_from, v_valid_to);
  elsif tg_table_name = 'injuries' then
    insert into belast.injuries_history
      (id, user_id, date, body_part, pain, note, updated_at, deleted, valid_from, valid_to)
    values
      (old.id, old.user_id, old.date, old.body_part, old.pain, old.note,
       old.updated_at, old.deleted, old.valid_from, v_valid_to);
  elsif tg_table_name = 'daily_entries' then
    insert into belast.daily_entries_history
      (id, user_id, date, sleep_score, sleep_hours, nutrition_score, rest_day, note,
       updated_at, deleted, valid_from, valid_to)
    values
      (old.id, old.user_id, old.date, old.sleep_score, old.sleep_hours, old.nutrition_score,
       old.rest_day, old.note, old.updated_at, old.deleted, old.valid_from, v_valid_to);
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists day_entries_archive on belast.day_entries;
create trigger day_entries_archive
  after insert or update or delete on belast.day_entries
  for each row execute function belast.archive_row_version();

drop trigger if exists categories_archive on belast.categories;
create trigger categories_archive
  after insert or update or delete on belast.categories
  for each row execute function belast.archive_row_version();

drop trigger if exists week_plans_archive on belast.week_plans;
create trigger week_plans_archive
  after insert or update or delete on belast.week_plans
  for each row execute function belast.archive_row_version();

-- RLS for historikktabeller: brukere har kun lesetilgang (SELECT).
-- Kun trigger-funksjonen (security definer) skriver til historikken.
alter table belast.day_entries_history enable row level security;
alter table belast.categories_history  enable row level security;
alter table belast.week_plans_history  enable row level security;

drop policy if exists "System skriver historikk (dager)" on belast.day_entries_history;
drop policy if exists "System skriver historikk (kategorier)" on belast.categories_history;
drop policy if exists "System skriver historikk (planer)" on belast.week_plans_history;

drop policy if exists "Brukere ser egen historikk (dager)" on belast.day_entries_history;
create policy "Brukere ser egen historikk (dager)"
  on belast.day_entries_history for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egen historikk (kategorier)" on belast.categories_history;
create policy "Brukere ser egen historikk (kategorier)"
  on belast.categories_history for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egen historikk (planer)" on belast.week_plans_history;
create policy "Brukere ser egen historikk (planer)"
  on belast.week_plans_history for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on belast.day_entries_history, belast.categories_history, belast.week_plans_history from anon, authenticated;
grant select on belast.day_entries_history, belast.categories_history, belast.week_plans_history to authenticated;

-- ============================================================================
-- 7. Belast v2.0 tabeller (se også supabase/migrations/005_v2_tables.sql)
--    Eksisterende day_entries / day_entries_history bevares urørt som arkiv.
-- ============================================================================

create table if not exists belast.sessions (
  id            uuid primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  date          date not null,
  activity      text not null,
  rpe           int  not null check (rpe between 1 and 10),
  duration_min  int  check (duration_min is null or duration_min >= 0),
  note          text,
  updated_at    timestamptz not null default now(),
  deleted       boolean not null default false,
  valid_from    timestamptz not null
);

create index if not exists sessions_user_date_idx
  on belast.sessions (user_id, date);

create table if not exists belast.injuries (
  id            uuid primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  date          date not null,
  body_part     text not null,
  pain          int  not null check (pain between 1 and 10),
  note          text,
  updated_at    timestamptz not null default now(),
  deleted       boolean not null default false,
  valid_from    timestamptz not null
);

create index if not exists injuries_user_date_idx
  on belast.injuries (user_id, date);

create table if not exists belast.daily_entries (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  date            date not null,
  sleep_score     int check (sleep_score is null or sleep_score between 1 and 10),
  sleep_hours     int check (sleep_hours is null or sleep_hours between 0 and 12),
  nutrition_score int check (nutrition_score is null or nutrition_score between 1 and 10),
  rest_day        boolean not null default false,
  note            text,
  updated_at      timestamptz not null default now(),
  deleted         boolean not null default false,
  valid_from      timestamptz not null,
  unique (user_id, date)
);

create index if not exists daily_entries_user_date_idx
  on belast.daily_entries (user_id, date);

create table if not exists belast.sessions_history (
  hist_id       bigint generated always as identity primary key,
  id            uuid not null,
  user_id       uuid not null,
  date          date not null,
  activity      text not null,
  rpe           int  not null,
  duration_min  int,
  note          text,
  updated_at    timestamptz not null,
  deleted       boolean not null,
  valid_from    timestamptz not null,
  valid_to      timestamptz not null
);
create index if not exists sessions_history_user_date_idx
  on belast.sessions_history (user_id, date, valid_from);

create table if not exists belast.injuries_history (
  hist_id       bigint generated always as identity primary key,
  id            uuid not null,
  user_id       uuid not null,
  date          date not null,
  body_part     text not null,
  pain          int  not null,
  note          text,
  updated_at    timestamptz not null,
  deleted       boolean not null,
  valid_from    timestamptz not null,
  valid_to      timestamptz not null
);
create index if not exists injuries_history_user_date_idx
  on belast.injuries_history (user_id, date, valid_from);

create table if not exists belast.daily_entries_history (
  hist_id         bigint generated always as identity primary key,
  id              uuid not null,
  user_id         uuid not null,
  date            date not null,
  sleep_score     int,
  sleep_hours     int,
  nutrition_score int,
  rest_day        boolean not null,
  note            text,
  updated_at      timestamptz not null,
  deleted         boolean not null,
  valid_from      timestamptz not null,
  valid_to        timestamptz not null
);
create index if not exists daily_entries_history_user_date_idx
  on belast.daily_entries_history (user_id, date, valid_from);

-- v2-triggere
drop trigger if exists sessions_valid_from on belast.sessions;
create trigger sessions_valid_from
  before insert or update on belast.sessions
  for each row execute function belast.set_valid_from();

drop trigger if exists injuries_valid_from on belast.injuries;
create trigger injuries_valid_from
  before insert or update on belast.injuries
  for each row execute function belast.set_valid_from();

drop trigger if exists daily_entries_valid_from on belast.daily_entries;
create trigger daily_entries_valid_from
  before insert or update on belast.daily_entries
  for each row execute function belast.set_valid_from();

drop trigger if exists sessions_archive on belast.sessions;
create trigger sessions_archive
  after insert or update or delete on belast.sessions
  for each row execute function belast.archive_row_version();

drop trigger if exists injuries_archive on belast.injuries;
create trigger injuries_archive
  after insert or update or delete on belast.injuries
  for each row execute function belast.archive_row_version();

drop trigger if exists daily_entries_archive on belast.daily_entries;
create trigger daily_entries_archive
  after insert or update or delete on belast.daily_entries
  for each row execute function belast.archive_row_version();

-- v2 Row Level Security
alter table belast.sessions enable row level security;
alter table belast.injuries enable row level security;
alter table belast.daily_entries enable row level security;
alter table belast.sessions_history enable row level security;
alter table belast.injuries_history enable row level security;
alter table belast.daily_entries_history enable row level security;

drop policy if exists "Brukere ser egne økter" on belast.sessions;
create policy "Brukere ser egne økter"
  on belast.sessions for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Brukere skriver egne økter" on belast.sessions;
create policy "Brukere skriver egne økter"
  on belast.sessions for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere oppdaterer egne økter" on belast.sessions;
create policy "Brukere oppdaterer egne økter"
  on belast.sessions for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere sletter egne økter" on belast.sessions;
create policy "Brukere sletter egne økter"
  on belast.sessions for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egne skader" on belast.injuries;
create policy "Brukere ser egne skader"
  on belast.injuries for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Brukere skriver egne skader" on belast.injuries;
create policy "Brukere skriver egne skader"
  on belast.injuries for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere oppdaterer egne skader" on belast.injuries;
create policy "Brukere oppdaterer egne skader"
  on belast.injuries for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere sletter egne skader" on belast.injuries;
create policy "Brukere sletter egne skader"
  on belast.injuries for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egne dagsregistreringer" on belast.daily_entries;
create policy "Brukere ser egne dagsregistreringer"
  on belast.daily_entries for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Brukere skriver egne dagsregistreringer" on belast.daily_entries;
create policy "Brukere skriver egne dagsregistreringer"
  on belast.daily_entries for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere oppdaterer egne dagsregistreringer" on belast.daily_entries;
create policy "Brukere oppdaterer egne dagsregistreringer"
  on belast.daily_entries for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Brukere sletter egne dagsregistreringer" on belast.daily_entries;
create policy "Brukere sletter egne dagsregistreringer"
  on belast.daily_entries for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Brukere ser egen historikk (økter)" on belast.sessions_history;
create policy "Brukere ser egen historikk (økter)"
  on belast.sessions_history for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Brukere ser egen historikk (skader)" on belast.injuries_history;
create policy "Brukere ser egen historikk (skader)"
  on belast.injuries_history for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Brukere ser egen historikk (dagsregistreringer)" on belast.daily_entries_history;
create policy "Brukere ser egen historikk (dagsregistreringer)"
  on belast.daily_entries_history for select to authenticated
  using ((select auth.uid()) = user_id);

-- Tilganger (minste privilegium)
revoke all on belast.sessions, belast.injuries, belast.daily_entries,
  belast.sessions_history, belast.injuries_history, belast.daily_entries_history,
  belast.day_entries, belast.categories, belast.week_plans,
  belast.day_entries_history, belast.categories_history, belast.week_plans_history
from anon;

revoke insert, update, delete on
  belast.sessions_history, belast.injuries_history, belast.daily_entries_history,
  belast.day_entries_history, belast.categories_history, belast.week_plans_history
from authenticated;

grant select, insert, update, delete on
  belast.sessions, belast.injuries, belast.daily_entries, belast.categories
to authenticated;
grant select on
  belast.sessions_history, belast.injuries_history, belast.daily_entries_history
to authenticated;

-- v2 Realtime-publikasjon
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'sessions'
  ) then
    alter publication supabase_realtime add table belast.sessions;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'injuries'
  ) then
    alter publication supabase_realtime add table belast.injuries;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'belast' and tablename = 'daily_entries'
  ) then
    alter publication supabase_realtime add table belast.daily_entries;
  end if;
end $$;

-- 8. GDPR-sletting (art. 17)
create or replace function belast.delete_all_my_v2_data()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from belast.sessions              where user_id = (select auth.uid());
  delete from belast.sessions_history      where user_id = (select auth.uid());
  delete from belast.injuries              where user_id = (select auth.uid());
  delete from belast.injuries_history      where user_id = (select auth.uid());
  delete from belast.daily_entries         where user_id = (select auth.uid());
  delete from belast.daily_entries_history where user_id = (select auth.uid());
  delete from belast.categories            where user_id = (select auth.uid());
  delete from belast.categories_history    where user_id = (select auth.uid());
$$;

create or replace function belast.delete_all_my_data()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from belast.sessions               where user_id = (select auth.uid());
  delete from belast.sessions_history       where user_id = (select auth.uid());
  delete from belast.injuries               where user_id = (select auth.uid());
  delete from belast.injuries_history       where user_id = (select auth.uid());
  delete from belast.daily_entries          where user_id = (select auth.uid());
  delete from belast.daily_entries_history  where user_id = (select auth.uid());
  delete from belast.categories             where user_id = (select auth.uid());
  delete from belast.categories_history     where user_id = (select auth.uid());
  delete from belast.day_entries            where user_id = (select auth.uid());
  delete from belast.day_entries_history    where user_id = (select auth.uid());
  delete from belast.week_plans             where user_id = (select auth.uid());
  delete from belast.week_plans_history     where user_id = (select auth.uid());
$$;

revoke execute on function belast.archive_row_version() from public, anon, authenticated;
revoke execute on function belast.set_valid_from() from public, anon, authenticated;
revoke execute on function belast.delete_all_my_v2_data() from public, anon;
revoke execute on function belast.delete_all_my_data() from public, anon;
grant execute on function belast.delete_all_my_v2_data() to authenticated;
grant execute on function belast.delete_all_my_data() to authenticated;

-- ============================================================================
-- Ferdig! Etter dette:
--   1. Gå til Authentication → Providers → Email
--   2. FJERN haken for "Confirm email" (kritisk for første innlogging)
--   3. Authentication → Users → Add user:
--        Email: <brukernavn>@belast.app
--        Password: <velg et sterkt passord>
--        Auto Confirm User: ✅ (hak av)
--   4. (Valgfritt) Sett visningsnavn i brukerens metadata:
--        user_metadata: { "player_name": "Ola" }
-- ============================================================================
