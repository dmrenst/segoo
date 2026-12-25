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
  select * into v_row from public.ai_access_requests
    where user_id = v_user_id and request_id = p_request_id for update;
  if not found or v_row.status <> 'approved' or v_row.consent_type <> 'temporary'
    or v_row.expires_at <= pg_catalog.clock_timestamp() then return '{}'::text[]; end if;
  select coalesce(array_agg(scope order by scope), '{}'::text[]) into v_claimed
    from pg_catalog.unnest(v_row.approved_scopes) as approved(scope)
    where scope = any(p_requested_scopes);
  -- A stale or concurrent request must not consume or finish another request's consent.
  if pg_catalog.cardinality(v_claimed) = 0 then return '{}'::text[]; end if;
  update public.ai_access_requests set status = 'consuming', updated_at = pg_catalog.clock_timestamp()
    where user_id = v_user_id and request_id = p_request_id;
  return v_claimed;
end;
$$;
revoke all on function public.claim_ai_temporary_request(uuid, text[]) from public, anon;
grant execute on function public.claim_ai_temporary_request(uuid, text[]) to authenticated;
