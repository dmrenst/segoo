drop function if exists public.ai_context_scope(text, date, date);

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
