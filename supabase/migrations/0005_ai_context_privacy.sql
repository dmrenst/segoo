create table public.ai_scope_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  allowed_scopes text[] not null default '{}'::text[],
  updated_at timestamptz not null default now(),
  constraint ai_scope_preferences_known_scopes check (allowed_scopes <@ array[
    'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
    'schedule.duration_summary', 'schedule.activity_summary',
    'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
    'finance.category_summary', 'finance.trend_summary',
    'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
    'memory.preferences', 'memory.goals', 'memory.habits'
  ]::text[])
);
alter table public.ai_scope_preferences enable row level security;
revoke all on public.ai_scope_preferences from public, anon, authenticated;
grant select on public.ai_scope_preferences to authenticated;
create policy "AI scopes: read own preferences" on public.ai_scope_preferences
  for select to authenticated using ((select auth.uid()) = user_id);

create table public.ai_access_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null default gen_random_uuid(),
  conversation_id uuid not null,
  requested_scopes text[] not null,
  approved_scopes text[] not null default '{}'::text[],
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'cancelled', 'expired', 'consuming', 'completed', 'failed')),
  consent_type text check (consent_type in ('persistent', 'temporary')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz,
  completed_at timestamptz,
  primary key (user_id, request_id),
  constraint ai_access_requests_known_scopes check (
    requested_scopes <@ array[
      'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
      'schedule.duration_summary', 'schedule.activity_summary',
      'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
      'finance.category_summary', 'finance.trend_summary',
      'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
      'memory.preferences', 'memory.goals', 'memory.habits'
    ]::text[] and approved_scopes <@ requested_scopes
  ),
  constraint ai_access_requests_scope_count check (
    cardinality(requested_scopes) between 1 and 16 and cardinality(approved_scopes) <= 16
  )
);
create index ai_access_requests_conversation_idx on public.ai_access_requests (user_id, conversation_id, created_at desc);
alter table public.ai_access_requests enable row level security;
revoke all on public.ai_access_requests from public, anon, authenticated;
grant select on public.ai_access_requests to authenticated;
create policy "AI access requests: read own" on public.ai_access_requests
  for select to authenticated using ((select auth.uid()) = user_id);

create table public.ai_context_audit (
  audit_id bigint generated always as identity primary key,
  request_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  scopes text[] not null default '{}'::text[],
  decision text not null check (decision in ('allowed', 'denied', 'consent_required', 'cancelled', 'error')),
  consent_type text check (consent_type in ('persistent', 'temporary')),
  status text not null,
  requested_at timestamptz not null default now(),
  completed_at timestamptz
);
create index ai_context_audit_user_time_idx on public.ai_context_audit (user_id, requested_at desc);
alter table public.ai_context_audit enable row level security;
revoke all on public.ai_context_audit from public, anon, authenticated;
grant insert, select on public.ai_context_audit to service_role;
grant usage, select on sequence public.ai_context_audit_audit_id_seq to service_role;

create or replace function public.set_ai_scope_preferences(
  p_expected_updated_at timestamptz,
  p_allowed_scopes text[]
) returns public.ai_scope_preferences
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_row public.ai_scope_preferences%rowtype;
  v_unique_count integer;
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_allowed_scopes is null or not (p_allowed_scopes <@ array[
    'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
    'schedule.duration_summary', 'schedule.activity_summary',
    'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
    'finance.category_summary', 'finance.trend_summary',
    'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
    'memory.preferences', 'memory.goals', 'memory.habits'
  ]::text[]) then raise exception 'invalid AI scopes' using errcode = '22023'; end if;
  select pg_catalog.count(distinct scope)::integer into v_unique_count
  from pg_catalog.unnest(p_allowed_scopes) as requested(scope);
  if v_unique_count <> pg_catalog.cardinality(p_allowed_scopes) then raise exception 'duplicate AI scopes' using errcode = '22023'; end if;

  select * into v_row from public.ai_scope_preferences where user_id = v_user_id for update;
  if found then
    if p_expected_updated_at is distinct from v_row.updated_at then
      raise sqlstate 'PT409' using message = 'AI scope preferences changed on another device';
    end if;
    update public.ai_scope_preferences set allowed_scopes = p_allowed_scopes, updated_at = pg_catalog.clock_timestamp()
      where user_id = v_user_id returning * into v_row;
    return v_row;
  end if;
  if p_expected_updated_at is not null then raise sqlstate 'PT409' using message = 'AI scope preferences changed on another device'; end if;
  insert into public.ai_scope_preferences (user_id, allowed_scopes) values (v_user_id, p_allowed_scopes)
    on conflict (user_id) do nothing returning * into v_row;
  if not found then raise sqlstate 'PT409' using message = 'AI scope preferences changed on another device'; end if;
  return v_row;
end;
$$;
revoke all on function public.set_ai_scope_preferences(timestamptz, text[]) from public, anon;
grant execute on function public.set_ai_scope_preferences(timestamptz, text[]) to authenticated;

create or replace function public.create_ai_access_request(p_conversation_id uuid, p_requested_scopes text[])
returns public.ai_access_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_row public.ai_access_requests%rowtype;
  v_unique_count integer;
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_conversation_id is null or p_requested_scopes is null or cardinality(p_requested_scopes) not between 1 and 16
    or not (p_requested_scopes <@ array[
      'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
      'schedule.duration_summary', 'schedule.activity_summary',
      'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
      'finance.category_summary', 'finance.trend_summary',
      'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
      'memory.preferences', 'memory.goals', 'memory.habits'
    ]::text[]) then raise exception 'invalid AI access request' using errcode = '22023'; end if;
  select pg_catalog.count(distinct scope)::integer into v_unique_count
  from pg_catalog.unnest(p_requested_scopes) as requested(scope);
  if v_unique_count <> pg_catalog.cardinality(p_requested_scopes) then raise exception 'duplicate AI scopes' using errcode = '22023'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text || ':' || p_conversation_id::text, 0));
  select * into v_row from public.ai_access_requests r
    where r.user_id = v_user_id and r.conversation_id = p_conversation_id
      and r.requested_scopes = p_requested_scopes and r.status in ('pending', 'denied')
    order by r.created_at desc limit 1;
  if found then
    if v_row.status = 'pending' and v_row.expires_at <= pg_catalog.clock_timestamp() then
      update public.ai_access_requests set status = 'expired', updated_at = pg_catalog.clock_timestamp()
        where user_id = v_user_id and request_id = v_row.request_id returning * into v_row;
    else return v_row;
    end if;
  end if;
  insert into public.ai_access_requests (user_id, conversation_id, requested_scopes, expires_at)
    values (v_user_id, p_conversation_id, p_requested_scopes, pg_catalog.clock_timestamp() + interval '10 minutes')
    returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.create_ai_access_request(uuid, text[]) from public, anon;
grant execute on function public.create_ai_access_request(uuid, text[]) to authenticated;

create or replace function public.respond_ai_access_request(
  p_request_id uuid,
  p_decision text,
  p_approved_scopes text[],
  p_consent_type text default null
) returns public.ai_access_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_row public.ai_access_requests%rowtype;
  v_scope_row public.ai_scope_preferences%rowtype;
  v_legacy public.ai_access_preferences%rowtype;
  v_modules text[];
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_request_id is null or p_decision not in ('approve', 'deny') or p_approved_scopes is null then
    raise exception 'invalid consent response' using errcode = '22023';
  end if;
  select * into v_row from public.ai_access_requests
    where user_id = v_user_id and request_id = p_request_id for update;
  if not found then raise exception 'AI access request unavailable' using errcode = 'P0002'; end if;
  if v_row.status <> 'pending' or v_row.expires_at <= pg_catalog.clock_timestamp() then
    if v_row.status = 'pending' then
      update public.ai_access_requests set status = 'expired', updated_at = pg_catalog.clock_timestamp()
        where user_id = v_user_id and request_id = p_request_id returning * into v_row;
    end if;
    raise exception 'AI access request is no longer pending' using errcode = 'PT409';
  end if;
  if p_decision = 'deny' then
    if pg_catalog.cardinality(p_approved_scopes) <> 0 then raise exception 'denial cannot approve scopes' using errcode = '22023'; end if;
    update public.ai_access_requests set status = 'denied', approved_scopes = '{}'::text[], consent_type = null,
      updated_at = pg_catalog.clock_timestamp(), completed_at = pg_catalog.clock_timestamp()
      where user_id = v_user_id and request_id = p_request_id returning * into v_row;
    return v_row;
  end if;
  if p_consent_type not in ('persistent', 'temporary') or pg_catalog.cardinality(p_approved_scopes) < 1
    or not (p_approved_scopes <@ v_row.requested_scopes) then
    raise exception 'approved scopes must be a non-empty subset of the request' using errcode = '22023';
  end if;

  if p_consent_type = 'persistent' then
    insert into public.ai_scope_preferences (user_id, allowed_scopes) values (v_user_id, '{}'::text[])
      on conflict (user_id) do nothing;
    select * into v_scope_row from public.ai_scope_preferences where user_id = v_user_id for update;
    update public.ai_scope_preferences set
      allowed_scopes = (select array_agg(distinct scope order by scope) from pg_catalog.unnest(v_scope_row.allowed_scopes || p_approved_scopes) as all_scopes(scope)),
      updated_at = pg_catalog.clock_timestamp()
      where user_id = v_user_id returning * into v_scope_row;

    insert into public.ai_access_preferences (user_id, allowed_modules, memory_access_enabled)
      values (v_user_id, '{}'::text[], false) on conflict (user_id) do nothing;
    select * into v_legacy from public.ai_access_preferences where user_id = v_user_id for update;
    select coalesce(array_agg(distinct module order by module), '{}'::text[]) into v_modules
      from pg_catalog.unnest(v_legacy.allowed_modules || array(
        select case when scope like 'memory.%' then null else split_part(scope, '.', 1) end
        from pg_catalog.unnest(p_approved_scopes) as approved(scope)
      )) as modules(module) where module is not null;
    update public.ai_access_preferences set
      allowed_modules = v_modules,
      memory_access_enabled = v_legacy.memory_access_enabled or exists (
        select 1 from pg_catalog.unnest(p_approved_scopes) as approved(scope) where scope like 'memory.%'
      ),
      updated_at = pg_catalog.clock_timestamp()
      where user_id = v_user_id;
  end if;

  update public.ai_access_requests set status = 'approved', approved_scopes = p_approved_scopes,
    consent_type = p_consent_type,
    expires_at = case when p_consent_type = 'temporary' then pg_catalog.clock_timestamp() + interval '5 minutes' else null end,
    updated_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id and request_id = p_request_id returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.respond_ai_access_request(uuid, text, text[], text) from public, anon;
grant execute on function public.respond_ai_access_request(uuid, text, text[], text) to authenticated;

create or replace function public.claim_ai_temporary_request(p_request_id uuid, p_requested_scopes text[])
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_row public.ai_access_requests%rowtype;
  v_claimed text[];
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_request_id is null or p_requested_scopes is null or not (p_requested_scopes <@ array[
    'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
    'schedule.duration_summary', 'schedule.activity_summary',
    'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
    'finance.category_summary', 'finance.trend_summary',
    'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
    'memory.preferences', 'memory.goals', 'memory.habits'
  ]::text[]) then raise exception 'invalid temporary request' using errcode = '22023'; end if;
  select * into v_row from public.ai_access_requests where user_id = v_user_id and request_id = p_request_id for update;
  if not found or v_row.status <> 'approved' or v_row.consent_type <> 'temporary'
    or v_row.expires_at <= pg_catalog.clock_timestamp() then return '{}'::text[]; end if;
  select coalesce(array_agg(scope order by scope), '{}'::text[]) into v_claimed
    from pg_catalog.unnest(v_row.approved_scopes) as approved(scope)
    where scope = any(p_requested_scopes);
  update public.ai_access_requests set status = 'consuming', updated_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id and request_id = p_request_id;
  return v_claimed;
end;
$$;
revoke all on function public.claim_ai_temporary_request(uuid, text[]) from public, anon;
grant execute on function public.claim_ai_temporary_request(uuid, text[]) to authenticated;

create or replace function public.cancel_ai_access_request(p_request_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_request_id is null then raise exception 'invalid request ID' using errcode = '22023'; end if;
  update public.ai_access_requests set status = 'cancelled', updated_at = pg_catalog.clock_timestamp(), completed_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id and request_id = p_request_id and status in ('pending', 'approved', 'consuming');
  return found;
end;
$$;
revoke all on function public.cancel_ai_access_request(uuid) from public, anon;
grant execute on function public.cancel_ai_access_request(uuid) to authenticated;

create or replace function public.finish_ai_temporary_request(p_request_id uuid, p_success boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_request_id is null or p_success is null then raise exception 'invalid request completion' using errcode = '22023'; end if;
  update public.ai_access_requests set status = case when p_success then 'completed' else 'failed' end,
    updated_at = pg_catalog.clock_timestamp(), completed_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id and request_id = p_request_id and status = 'consuming' and consent_type = 'temporary';
  return found;
end;
$$;
revoke all on function public.finish_ai_temporary_request(uuid, boolean) from public, anon;
grant execute on function public.finish_ai_temporary_request(uuid, boolean) to authenticated;

create or replace function public.ai_context_scope(p_scope text, p_from_date date, p_to_date date, p_request_id uuid default null)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_result jsonb;
begin
  if v_user_id is null then raise exception 'authentication required' using errcode = '28000'; end if;
  if p_from_date is null or p_to_date is null or p_from_date > p_to_date or p_to_date - p_from_date > 366 then
    raise exception 'invalid AI context date range' using errcode = '22023';
  end if;
  if p_scope not in (
    'schedule.task_summary', 'schedule.completion_stats', 'schedule.deadline_summary',
    'schedule.duration_summary', 'schedule.activity_summary',
    'finance.income_summary', 'finance.expense_summary', 'finance.balance_summary',
    'finance.category_summary', 'finance.trend_summary',
    'saving.goal_summary', 'saving.goal_progress', 'saving.allocation_summary',
    'memory.preferences', 'memory.goals', 'memory.habits'
  ) then raise exception 'unknown AI context scope' using errcode = '22023'; end if;
  if not exists (
    select 1 from public.ai_scope_preferences sp
    where sp.user_id = v_user_id and p_scope = any(sp.allowed_scopes)
      and (
        (p_scope like 'memory.%' and exists (
          select 1 from public.ai_access_preferences ap where ap.user_id = v_user_id and ap.memory_access_enabled
        ))
        or (p_scope not like 'memory.%' and exists (
          select 1 from public.ai_access_preferences ap where ap.user_id = v_user_id
            and (ap.allowed_modules @> array[split_part(p_scope, '.', 1)]::text[] or ap.allowed_modules @> array['*']::text[])
        ))
      )
  ) and not exists (
    select 1 from public.ai_access_requests ar
    where ar.user_id = v_user_id and ar.request_id = p_request_id and ar.status = 'consuming'
      and ar.consent_type = 'temporary' and ar.expires_at > pg_catalog.clock_timestamp()
      and p_scope = any(ar.approved_scopes)
  ) then
    raise exception 'AI context scope is not authorized' using errcode = '42501';
  end if;

  if p_scope = 'schedule.task_summary' then
    select jsonb_build_object('task_count', count(*)::bigint,
      'open_count', count(*) filter (where not coalesce((payload->>'completed')::boolean, false))::bigint,
      'completed_count', count(*) filter (where coalesce((payload->>'completed')::boolean, false))::bigint,
      'high_priority_open_count', count(*) filter (where payload->>'priority' = 'high' and not coalesce((payload->>'completed')::boolean, false))::bigint)
    into v_result from public.sync_records where user_id = v_user_id and module = 'schedule_task' and not deleted;
  elsif p_scope = 'schedule.completion_stats' then
    select jsonb_build_object(
      'tasks_total', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_task' and not deleted),
      'tasks_completed', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_task' and not deleted and coalesce((payload->>'completed')::boolean,false)),
      'activities_total', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted and (payload->>'date')::date between p_from_date and p_to_date),
      'activities_completed', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted and payload->>'status'='completed' and (payload->>'date')::date between p_from_date and p_to_date),
      'activities_delayed', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted and payload->>'status'='delayed' and (payload->>'date')::date between p_from_date and p_to_date),
      'activities_skipped', (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted and payload->>'status'='skipped' and (payload->>'date')::date between p_from_date and p_to_date))
    into v_result;
  elsif p_scope = 'schedule.deadline_summary' then
    select jsonb_build_object('overdue', count(*) filter (where (payload->>'deadline')::date < current_date)::bigint,
      'due_in_7_days', count(*) filter (where (payload->>'deadline')::date between current_date and current_date + 7)::bigint,
      'due_in_30_days', count(*) filter (where (payload->>'deadline')::date between current_date and current_date + 30)::bigint)
    into v_result from public.sync_records where user_id=v_user_id and module='schedule_task' and not deleted
      and not coalesce((payload->>'completed')::boolean,false) and coalesce(payload->>'deadline','') <> '';
  elsif p_scope = 'schedule.duration_summary' then
    select jsonb_build_object(
      'open_estimated_minutes', (select coalesce(sum((payload->>'estimatedMinutes')::bigint),0) from public.sync_records where user_id=v_user_id and module='schedule_task' and not deleted and not coalesce((payload->>'completed')::boolean,false)),
      'actual_minutes', (select coalesce(sum((payload->>'actualMinutes')::bigint),0) from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted and (payload->>'date')::date between p_from_date and p_to_date))
    into v_result;
  elsif p_scope = 'schedule.activity_summary' then
    select jsonb_build_object('total', count(*)::bigint,
      'planned', count(*) filter (where payload->>'status'='planned')::bigint,
      'in_progress', count(*) filter (where payload->>'status'='in_progress')::bigint,
      'completed', count(*) filter (where payload->>'status'='completed')::bigint,
      'delayed', count(*) filter (where payload->>'status'='delayed')::bigint,
      'skipped', count(*) filter (where payload->>'status'='skipped')::bigint)
    into v_result from public.sync_records where user_id=v_user_id and module='schedule_block' and not deleted
      and (payload->>'date')::date between p_from_date and p_to_date;
  elsif p_scope in ('finance.income_summary','finance.expense_summary') then
    select jsonb_build_object('transaction_count', count(*)::bigint, 'total_amount', coalesce(sum((payload->>'amount')::bigint),0)) into v_result
    from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted
      and payload->>'kind' = case when p_scope='finance.income_summary' then 'income' else 'expense' end
      and left(payload->>'occurredAt',10)::date between p_from_date and p_to_date;
  elsif p_scope = 'finance.balance_summary' then
    select jsonb_build_object('wallet_balance_total',
      coalesce((select sum((payload->>'openingBalance')::bigint) from public.sync_records where user_id=v_user_id and module='finance_wallet' and not deleted),0)
      + coalesce((select sum(case
        when payload->>'kind'='income' then (payload->>'amount')::bigint
        when payload->>'kind'='expense' then -(payload->>'amount')::bigint
        when payload->>'kind'='saving_contribution' and coalesce(payload->>'sourceType','internal') <> 'external' then -(payload->>'amount')::bigint
        when payload->>'kind'='saving_withdrawal' and coalesce(payload->>'sourceType','internal') <> 'external' then (payload->>'amount')::bigint
        else 0 end) from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted),0))
    into v_result;
  elsif p_scope = 'finance.category_summary' then
    select coalesce(jsonb_agg(jsonb_build_object('bucket', bucket, 'kind', kind, 'transaction_count', transaction_count, 'total_amount', total_amount) order by kind,bucket),'[]'::jsonb)
    into v_result from (
      select case payload->>'categoryId'
        when 'default-expense-food' then 'food' when 'default-expense-transport' then 'transport'
        when 'default-expense-bills' then 'bills' when 'default-expense-shopping' then 'shopping'
        when 'default-expense-health' then 'health' when 'default-expense-leisure' then 'leisure'
        when 'default-income-salary' then 'income' when 'default-income-business' then 'income'
        when 'default-income-gift' then 'income' when 'default-income-other' then 'income'
        else 'other' end as bucket,
        payload->>'kind' as kind, count(*)::bigint as transaction_count, sum((payload->>'amount')::bigint) as total_amount
      from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted
        and payload->>'kind' in ('income','expense') and left(payload->>'occurredAt',10)::date between p_from_date and p_to_date
      group by 1,2
    ) grouped;
  elsif p_scope = 'finance.trend_summary' then
    select coalesce(jsonb_agg(jsonb_build_object('month',month,'income',income,'expense',expense) order by month),'[]'::jsonb) into v_result
    from (
      select to_char(date_trunc('month',left(payload->>'occurredAt',10)::date),'YYYY-MM') as month,
        coalesce(sum((payload->>'amount')::bigint) filter (where payload->>'kind'='income'),0) as income,
        coalesce(sum((payload->>'amount')::bigint) filter (where payload->>'kind'='expense'),0) as expense
      from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted
        and payload->>'kind' in ('income','expense') and left(payload->>'occurredAt',10)::date between greatest(p_from_date, p_to_date - 180) and p_to_date
      group by 1
    ) grouped;
  elsif p_scope = 'saving.goal_summary' then
    select jsonb_build_object('goal_count', count(*)::bigint,
      'active_goal_count', count(*) filter (where payload->>'status'='active' and not coalesce((payload->>'archived')::boolean,false))::bigint,
      'target_total', coalesce(sum((payload->>'targetAmount')::bigint) filter (where payload->>'targetAmount' is not null),0))
    into v_result from public.sync_records where user_id=v_user_id and module='saving_goal' and not deleted;
  elsif p_scope = 'saving.goal_progress' then
    select jsonb_build_object('goal_count', goal_count, 'target_total', target_total, 'current_total', current_total,
      'progress_percent', case when target_total=0 then 0 else round(current_total * 100.0 / target_total)::bigint end)
    into v_result from (
      select (select count(*)::bigint from public.sync_records where user_id=v_user_id and module='saving_goal' and not deleted) as goal_count,
        coalesce((select sum((payload->>'targetAmount')::bigint) from public.sync_records where user_id=v_user_id and module='saving_goal' and not deleted and payload->>'targetAmount' is not null),0) as target_total,
        coalesce((select sum((payload->>'externalOpeningBalance')::bigint) from public.sync_records where user_id=v_user_id and module='saving_goal' and not deleted),0)
        + coalesce((select sum(case when payload->>'kind'='saving_contribution' then (payload->>'amount')::bigint else -(payload->>'amount')::bigint end)
          from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted and payload->>'kind' in ('saving_contribution','saving_withdrawal')),0) as current_total
    ) progress;
  elsif p_scope = 'saving.allocation_summary' then
    select jsonb_build_object(
      'contribution_count', count(*) filter (where payload->>'kind'='saving_contribution')::bigint,
      'contribution_total', coalesce(sum((payload->>'amount')::bigint) filter (where payload->>'kind'='saving_contribution'),0),
      'withdrawal_count', count(*) filter (where payload->>'kind'='saving_withdrawal')::bigint,
      'withdrawal_total', coalesce(sum((payload->>'amount')::bigint) filter (where payload->>'kind'='saving_withdrawal'),0),
      'internal_total', coalesce(sum(case when coalesce(payload->>'sourceType','internal') <> 'external' and payload->>'kind'='saving_contribution' then (payload->>'amount')::bigint when coalesce(payload->>'sourceType','internal') <> 'external' then -(payload->>'amount')::bigint else 0 end),0),
      'external_total', coalesce(sum(case when payload->>'sourceType'='external' and payload->>'kind'='saving_contribution' then (payload->>'amount')::bigint when payload->>'sourceType'='external' then -(payload->>'amount')::bigint else 0 end),0))
    into v_result from public.sync_records where user_id=v_user_id and module='finance_transaction' and not deleted
      and payload->>'kind' in ('saving_contribution','saving_withdrawal') and left(payload->>'occurredAt',10)::date between p_from_date and p_to_date;
  elsif p_scope in ('memory.preferences','memory.goals','memory.habits') then
    select coalesce(jsonb_agg(jsonb_build_object('kind', payload->>'kind', 'content', payload->>'content', 'updated_at', payload->>'updatedAt') order by payload->>'updatedAt' desc),'[]'::jsonb)
    into v_result from (
      select payload from public.sync_records where user_id=v_user_id and module='ai_memory_item' and not deleted
        and payload->>'kind' = case p_scope when 'memory.preferences' then 'preference' when 'memory.goals' then 'goal' else 'habit' end
      order by payload->>'updatedAt' desc limit 20
    ) memory_rows;
  else
    raise exception 'unknown AI context scope' using errcode = '22023';
  end if;
  return coalesce(v_result, '{}'::jsonb);
end;
$$;
revoke all on function public.ai_context_scope(text, date, date, uuid) from public, anon;
grant execute on function public.ai_context_scope(text, date, date, uuid) to authenticated;
