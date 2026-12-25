-- ============================================================================
-- Belast v2.0 – migrasjon 006: repeterbar migrering fra day_entries (+ history)
-- til sessions, injuries og daily_entries (+ history) i skjemaet `belast`.
--
-- VIKTIG:
--   - `belast.day_entries`, `belast.day_entries_history` og `belast.categories`
--     leses kun (røres aldri).
--   - Skriptet kan kjøres på nytt når som helst: det tømmer KUN de 6 nye
--     v2-tabellene og bygger dem på nytt deterministisk.
-- ============================================================================

create or replace function belast.split_day_activities(
  p_activities text[],
  p_load int,
  p_duration_min int
)
returns table (
  activity text,
  rpe int,
  duration_min int,
  flag text
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_acts text[] := array[]::text[];
  v_act text;
  v_count int;
  v_has_kamp_trening boolean;
  v_fixed_keys text[] := array['trening_hana', 'trening_akademi', 'kamp_hana', 'kamp_akademi', 'styrketrening', 'gym'];
  v_priority text[] := array['gym', 'styrketrening', 'kamp_hana', 'kamp_akademi', 'trening_hana', 'trening_akademi'];
  v_absorber text := null;
  v_fixed_sum int := 0;
  v_remaining int := 0;
  v_reassign_target text := null;
  v_base_flag text := null;
  v_load int := coalesce(p_load, 5);
  v_dur int;
  v_raw_rpe int;
  v_clamped_rpe int;
  v_row_flags text[];
begin
  -- Filtrer bort 'hviledag'/tomme og fjern duplikater (bevar rekkefølge)
  if p_activities is not null then
    foreach v_act in array p_activities loop
      if v_act is null or btrim(v_act) = '' or v_act = 'hviledag' then
        continue;
      end if;
      if not (v_act = any(v_acts)) then
        v_acts := array_append(v_acts, v_act);
      end if;
    end loop;
  end if;

  v_count := coalesce(array_length(v_acts, 1), 0);
  if v_count = 0 then
    return;
  end if;

  -- Én-aktivitetsdag: behold original varighet og RPE
  if v_count = 1 then
    v_row_flags := array[]::text[];
    if p_load is null then
      v_row_flags := array_append(v_row_flags, 'null_load_defaulted');
    end if;
    v_clamped_rpe := greatest(1, least(10, v_load));
    if v_clamped_rpe <> v_load then
      v_row_flags := array_append(v_row_flags, 'rpe_clamped');
    end if;
    activity := v_acts[1];
    rpe := v_clamped_rpe;
    duration_min := p_duration_min;
    flag := nullif(array_to_string(v_row_flags, ','), '');
    return next;
    return;
  end if;

  -- Fler-aktivitetsdag
  v_has_kamp_trening := exists (
    select 1 from unnest(v_acts) a
    where a in ('trening_hana', 'trening_akademi', 'kamp_hana', 'kamp_akademi')
  );

  -- Velg absorber: 'egentrening' hvis med, ellers første ikke-fast kategori ('annet' / egendefinert)
  if 'egentrening' = any(v_acts) then
    v_absorber := 'egentrening';
  else
    foreach v_act in array v_acts loop
      if not (v_act = any(v_fixed_keys)) then
        v_absorber := v_act;
        exit;
      end if;
    end loop;
  end if;

  -- Summer faste varigheter
  foreach v_act in array v_acts loop
    if v_act in ('trening_hana', 'trening_akademi') then
      v_fixed_sum := v_fixed_sum + 90;
    elsif v_act in ('kamp_hana', 'kamp_akademi') then
      v_fixed_sum := v_fixed_sum + 70;
    elsif v_act in ('styrketrening', 'gym') then
      v_fixed_sum := v_fixed_sum + 60;
    end if;
  end loop;

  if p_duration_min is null then
    v_remaining := 0;
    v_base_flag := 'null_duration';
  elsif v_fixed_sum > p_duration_min then
    v_remaining := 0;
    v_base_flag := 'fixed_exceeds_duration';
  else
    v_remaining := p_duration_min - v_fixed_sum;
  end if;

  -- Hvis ingen absorber og det finnes restminutter, tilordne til første treff i prioritert rekkefølge
  if v_absorber is null and v_remaining > 0 then
    foreach v_act in array v_priority loop
      if v_act = any(v_acts) then
        v_reassign_target := v_act;
        exit;
      end if;
    end loop;
  end if;

  foreach v_act in array v_acts loop
    v_row_flags := array[]::text[];
    if v_base_flag is not null then
      v_row_flags := array_append(v_row_flags, v_base_flag);
    end if;
    if p_load is null then
      v_row_flags := array_append(v_row_flags, 'null_load_defaulted');
    end if;

    -- Varighet
    if v_act in ('trening_hana', 'trening_akademi') then
      v_dur := 90;
    elsif v_act in ('kamp_hana', 'kamp_akademi') then
      v_dur := 70;
    elsif v_act in ('styrketrening', 'gym') then
      v_dur := 60;
    elsif v_act = v_absorber then
      v_dur := v_remaining;
    else
      v_dur := 0;
    end if;

    if v_reassign_target is not null and v_act = v_reassign_target then
      v_dur := v_dur + v_remaining;
      v_row_flags := array_append(v_row_flags, 'leftover_reassigned');
    end if;

    -- RPE
    if v_act in ('trening_hana', 'trening_akademi', 'kamp_hana', 'kamp_akademi') then
      v_raw_rpe := v_load;
    elsif v_act = 'styrketrening' then
      v_raw_rpe := v_load - case when v_has_kamp_trening then 2 else 0 end;
    elsif v_act = 'gym' then
      v_raw_rpe := v_load - 2 - case when v_has_kamp_trening then 2 else 0 end;
    else
      -- egentrening, annet eller egendefinerte kategorier
      v_raw_rpe := v_load - case when v_has_kamp_trening then 2 else 0 end;
    end if;

    v_clamped_rpe := greatest(1, least(10, v_raw_rpe));
    if v_clamped_rpe <> v_raw_rpe then
      v_row_flags := array_append(v_row_flags, 'rpe_clamped');
    end if;

    activity := v_act;
    rpe := v_clamped_rpe;
    duration_min := v_dur;
    flag := nullif(array_to_string(v_row_flags, ','), '');
    return next;
  end loop;
end $$;

begin;

truncate table
  belast.sessions_history,
  belast.injuries_history,
  belast.daily_entries_history,
  belast.sessions,
  belast.injuries,
  belast.daily_entries;

-- Aktive dagsregistreringer
insert into belast.daily_entries
  (id, user_id, date, sleep_score, sleep_hours, nutrition_score, rest_day, note, updated_at, deleted, valid_from)
select
  md5('daily:' || d.user_id::text || ':' || d.date::text)::uuid,
  d.user_id,
  d.date,
  d.sleep_score,
  null,
  d.nutrition_score,
  (coalesce(array_length(d.activities, 1), 0) = 0 or d.activities = array['hviledag']),
  d.note,
  d.updated_at,
  d.deleted,
  d.valid_from
from belast.day_entries d;

-- Aktive økter
insert into belast.sessions
  (id, user_id, date, activity, rpe, duration_min, note, updated_at, deleted, valid_from)
select
  md5('session:' || d.user_id::text || ':' || d.date::text || ':' || s.activity || ':' || s.ord::text)::uuid,
  d.user_id,
  d.date,
  s.activity,
  s.rpe,
  s.duration_min,
  null,
  d.updated_at,
  d.deleted,
  d.valid_from
from belast.day_entries d
cross join lateral belast.split_day_activities(d.activities, d.load, d.duration_min)
  with ordinality as s(activity, rpe, duration_min, flag, ord);

-- Aktive skader
insert into belast.injuries
  (id, user_id, date, body_part, pain, note, updated_at, deleted, valid_from)
select
  md5('injury:' || d.user_id::text || ':' || d.date::text || ':' || p.ord::text)::uuid,
  d.user_id,
  d.date,
  p.elem->>'bodyPart',
  greatest(1, least(10, (p.elem->>'level')::int)),
  nullif(p.elem->>'note', ''),
  d.updated_at,
  d.deleted,
  d.valid_from
from belast.day_entries d
cross join lateral jsonb_array_elements(coalesce(d.pains, '[]'::jsonb))
  with ordinality as p(elem, ord)
where jsonb_typeof(p.elem) = 'object'
  and p.elem ? 'bodyPart'
  and p.elem ? 'level';

-- Historikk: dagsregistreringer (bevarer original valid_from / valid_to)
insert into belast.daily_entries_history
  (id, user_id, date, sleep_score, sleep_hours, nutrition_score, rest_day, note, updated_at, deleted, valid_from, valid_to)
select
  md5('daily:' || h.user_id::text || ':' || h.date::text)::uuid,
  h.user_id,
  h.date,
  h.sleep_score,
  null,
  h.nutrition_score,
  (coalesce(array_length(h.activities, 1), 0) = 0 or h.activities = array['hviledag']),
  h.note,
  h.updated_at,
  h.deleted,
  h.valid_from,
  h.valid_to
from belast.day_entries_history h;

-- Historikk: økter
insert into belast.sessions_history
  (id, user_id, date, activity, rpe, duration_min, note, updated_at, deleted, valid_from, valid_to)
select
  md5('session:' || h.user_id::text || ':' || h.date::text || ':' || s.activity || ':' || s.ord::text)::uuid,
  h.user_id,
  h.date,
  s.activity,
  s.rpe,
  s.duration_min,
  null,
  h.updated_at,
  h.deleted,
  h.valid_from,
  h.valid_to
from belast.day_entries_history h
cross join lateral belast.split_day_activities(h.activities, h.load, h.duration_min)
  with ordinality as s(activity, rpe, duration_min, flag, ord);

-- Historikk: skader
insert into belast.injuries_history
  (id, user_id, date, body_part, pain, note, updated_at, deleted, valid_from, valid_to)
select
  md5('injury:' || h.user_id::text || ':' || h.date::text || ':' || p.ord::text)::uuid,
  h.user_id,
  h.date,
  p.elem->>'bodyPart',
  greatest(1, least(10, (p.elem->>'level')::int)),
  nullif(p.elem->>'note', ''),
  h.updated_at,
  h.deleted,
  h.valid_from,
  h.valid_to
from belast.day_entries_history h
cross join lateral jsonb_array_elements(coalesce(h.pains, '[]'::jsonb))
  with ordinality as p(elem, ord)
where jsonb_typeof(p.elem) = 'object'
  and p.elem ? 'bodyPart'
  and p.elem ? 'level';

commit;

-- Kontrollrapport (antall + eventuelle flagg på fler-aktivitetsdager)
select
  (select count(*) from belast.day_entries) as v1_day_entries,
  (select count(*) from belast.day_entries_history) as v1_day_entries_history,
  (select count(*) from belast.daily_entries) as v2_daily_entries,
  (select count(*) from belast.sessions) as v2_sessions,
  (select count(*) from belast.injuries) as v2_injuries,
  (select count(*) from belast.daily_entries_history) as v2_daily_entries_history,
  (select count(*) from belast.sessions_history) as v2_sessions_history,
  (select count(*) from belast.injuries_history) as v2_injuries_history;
