-- ============================================================================
-- Belast – migrasjon 007: sikkerhets- og GDPR-herding
--
-- Idempotent skript som kan kjøres flere ganger i Supabase SQL Editor.
-- Tiltak:
--   1. Fjerner anon-rettigheter på alle tabeller og fremtidige default privileges
--      i skjemaet `belast`.
--   2. Fjerner `with check (true)` INSERT-policyer og skrive-grants på legacy
--      historikktabeller (kun trigger-funksjonen med security definer skriver).
--   3. Oppdaterer legacy RLS-policyer til `to authenticated`, `(select auth.uid())`
--      og legger til `with check` på UPDATE-policyer.
--   4. Oppdaterer `belast.delete_all_my_data()` slik at den sletter ALLE
--      brukerens data (både v2 og legacy-arkiv) i henhold til GDPR art. 17.
-- ============================================================================

-- 1. Tilganger (minste privilegium)
revoke all on all tables in schema belast from anon;
revoke all on all functions in schema belast from anon;

alter default privileges in schema belast
  revoke select, insert, update, delete on tables from anon;
alter default privileges in schema belast
  revoke execute on functions from anon;

grant usage on schema belast to authenticated, service_role;

-- Legacy historikktabeller: kun SELECT for authenticated
revoke insert, update, delete on
  belast.day_entries_history,
  belast.categories_history,
  belast.week_plans_history
from authenticated;

grant select, insert, update, delete on
  belast.day_entries,
  belast.categories,
  belast.week_plans
to authenticated;

grant select on
  belast.day_entries_history,
  belast.categories_history,
  belast.week_plans_history
to authenticated;

-- 2. Legacy RLS-policyer (strammet inn til authenticated + with check + select auth.uid())
alter table belast.day_entries enable row level security;
alter table belast.categories enable row level security;
alter table belast.week_plans enable row level security;
alter table belast.day_entries_history enable row level security;
alter table belast.categories_history enable row level security;
alter table belast.week_plans_history enable row level security;

-- day_entries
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

-- categories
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

-- week_plans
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

-- Legacy historikktabeller: fjern farlige `with check (true)` INSERT-policyer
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

-- 3. Full GDPR art. 17-sletting: sletter BÅDE v2-tabeller og legacy-arkiv (+ historikk).
--    Aktive tabeller slettes før historikk (eventuell DELETE-trigger-rad fjernes rett etter).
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

revoke execute on function belast.delete_all_my_data() from public, anon;
grant execute on function belast.delete_all_my_data() to authenticated;

-- Sørg for at interne triggerfunksjoner ikke kan kalles direkte via RPC
do $$
begin
  if to_regprocedure('belast.archive_row_version()') is not null then
    revoke execute on function belast.archive_row_version() from public, anon, authenticated;
  end if;
  if to_regprocedure('belast.set_valid_from()') is not null then
    revoke execute on function belast.set_valid_from() from public, anon, authenticated;
  end if;
  if to_regprocedure('belast.delete_all_my_v2_data()') is not null then
    revoke execute on function belast.delete_all_my_v2_data() from public, anon;
    grant execute on function belast.delete_all_my_v2_data() to authenticated;
  end if;
end $$;
