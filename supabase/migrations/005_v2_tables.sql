-- ============================================================================
-- Belast v2.0 – migrasjon 005: opprett normaliserte tabeller i skjemaet `belast`
-- (sessions, injuries, daily_entries + SCD2-historikktabeller).
--
-- VIKTIG: Eksisterende tabeller (day_entries, day_entries_history, categories,
-- categories_history, week_plans, week_plans_history) og delete_all_my_data()
-- røres IKKE.
-- ============================================================================

-- 1. Aktive tabeller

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

-- 2. SCD2-historikktabeller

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

-- 3. Trigger-funksjoner (bevarer v1-oppførsel og legger til v2-tabeller)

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

create or replace function belast.archive_row_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_valid_to timestamptz := case when tg_op = 'DELETE' then now() else coalesce(new.updated_at, now()) end;
begin
  if tg_op = 'INSERT' then
    return new;
  end if;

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

-- 4. Row Level Security & tilganger

alter table belast.sessions enable row level security;
alter table belast.injuries enable row level security;
alter table belast.daily_entries enable row level security;
alter table belast.sessions_history enable row level security;
alter table belast.injuries_history enable row level security;
alter table belast.daily_entries_history enable row level security;

-- sessions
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

-- injuries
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

-- daily_entries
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

-- Historikktabeller: kun SELECT for authenticated (trigger skriver med security definer)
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

-- Grants (overstyrer eventuelle default privileges på skjemaet)
revoke all on belast.sessions, belast.injuries, belast.daily_entries,
  belast.sessions_history, belast.injuries_history, belast.daily_entries_history from anon;
revoke all on belast.sessions_history, belast.injuries_history, belast.daily_entries_history from authenticated;

grant select, insert, update, delete on belast.sessions, belast.injuries, belast.daily_entries to authenticated;
grant select on belast.sessions_history, belast.injuries_history, belast.daily_entries_history to authenticated;

-- 5. Realtime-publikasjon (idempotent)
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

-- 6. GDPR-sletting for v2 (sletter ALDRI day_entries / day_entries_history)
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

revoke execute on function belast.archive_row_version() from public, anon, authenticated;
revoke execute on function belast.set_valid_from() from public, anon, authenticated;
revoke execute on function belast.delete_all_my_v2_data() from public, anon;
grant execute on function belast.delete_all_my_v2_data() to authenticated;
