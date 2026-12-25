create table public.ai_access_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  allowed_modules text[] not null default '{}'::text[],
  memory_access_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint ai_access_preferences_allowed_modules_check
    check (allowed_modules <@ array['schedule', 'finance', 'saving']::text[])
);

alter table public.ai_access_preferences enable row level security;
revoke all on public.ai_access_preferences from anon, authenticated;
grant select on public.ai_access_preferences to authenticated;

create policy "AI access: read own preferences" on public.ai_access_preferences
  for select to authenticated using ((select auth.uid()) = user_id);

create or replace function public.set_ai_access_preferences(
  p_expected_updated_at timestamptz,
  p_allowed_modules text[],
  p_memory_access_enabled boolean
) returns public.ai_access_preferences
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_preferences public.ai_access_preferences%rowtype;
  v_unique_count integer;
begin
  if v_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if p_allowed_modules is null
    or not (p_allowed_modules <@ array['schedule', 'finance', 'saving']::text[])
    or p_memory_access_enabled is null then
    raise exception 'invalid AI access preferences' using errcode = '22023';
  end if;
  select pg_catalog.count(distinct requested.module)::integer into v_unique_count
  from pg_catalog.unnest(p_allowed_modules) as requested(module);
  if v_unique_count <> pg_catalog.cardinality(p_allowed_modules) then
    raise exception 'duplicate AI access module' using errcode = '22023';
  end if;

  select * into v_preferences from public.ai_access_preferences
  where user_id = v_user_id for update;
  if found then
    if p_expected_updated_at is distinct from v_preferences.updated_at then
      raise exception 'AI access preferences changed on another device' using errcode = '40001';
    end if;
    update public.ai_access_preferences set
      allowed_modules = p_allowed_modules,
      memory_access_enabled = p_memory_access_enabled,
      updated_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id returning * into v_preferences;
    return v_preferences;
  end if;

  if p_expected_updated_at is not null then
    raise exception 'AI access preferences changed on another device' using errcode = '40001';
  end if;
  insert into public.ai_access_preferences (user_id, allowed_modules, memory_access_enabled)
  values (v_user_id, p_allowed_modules, p_memory_access_enabled)
  on conflict (user_id) do nothing
  returning * into v_preferences;
  if not found then
    raise exception 'AI access preferences changed on another device' using errcode = '40001';
  end if;
  return v_preferences;
end;
$$;

revoke all on function public.set_ai_access_preferences(timestamptz, text[], boolean)
  from public, anon;
grant execute on function public.set_ai_access_preferences(timestamptz, text[], boolean)
  to authenticated;

create table public.ai_request_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0)
);
alter table public.ai_request_limits enable row level security;
revoke all on public.ai_request_limits from public, anon, authenticated;

create or replace function public.consume_ai_request_limit(
  p_user_id uuid,
  p_limit integer,
  p_window_seconds integer
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_allowed boolean;
begin
  if p_user_id is null or p_limit not between 1 and 1000 or p_window_seconds not between 1 and 86400 then
    raise exception 'invalid rate limit parameters' using errcode = '22023';
  end if;

  insert into public.ai_request_limits as current_limit (user_id, window_started_at, request_count)
  values (p_user_id, pg_catalog.clock_timestamp(), 1)
  on conflict (user_id) do update set
    window_started_at = case
      when current_limit.window_started_at <= pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => p_window_seconds)
        then pg_catalog.clock_timestamp()
      else current_limit.window_started_at
    end,
    request_count = case
      when current_limit.window_started_at <= pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => p_window_seconds)
        then 1
      else current_limit.request_count + 1
    end
  returning request_count <= p_limit into v_allowed;

  return v_allowed;
end;
$$;

revoke all on function public.consume_ai_request_limit(uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_ai_request_limit(uuid, integer, integer) to service_role;
