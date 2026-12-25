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
      raise sqlstate 'PT409' using message = 'AI access preferences changed on another device';
    end if;
    update public.ai_access_preferences set
      allowed_modules = p_allowed_modules,
      memory_access_enabled = p_memory_access_enabled,
      updated_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id returning * into v_preferences;
    return v_preferences;
  end if;

  if p_expected_updated_at is not null then
    raise sqlstate 'PT409' using message = 'AI access preferences changed on another device';
  end if;
  insert into public.ai_access_preferences (user_id, allowed_modules, memory_access_enabled)
  values (v_user_id, p_allowed_modules, p_memory_access_enabled)
  on conflict (user_id) do nothing
  returning * into v_preferences;
  if not found then
    raise sqlstate 'PT409' using message = 'AI access preferences changed on another device';
  end if;
  return v_preferences;
end;
$$;
