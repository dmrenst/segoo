create table public.sync_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  module text not null check (module ~ '^[a-z][a-z0-9_-]{0,39}$'),
  record_id text not null check (char_length(record_id) between 1 and 120),
  revision bigint not null check (revision > 0),
  payload jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  last_operation_id uuid not null,
  primary key (user_id, module, record_id),
  check ((deleted and payload is null) or (not deleted and payload is not null))
);

create table public.sync_operation_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id uuid not null,
  module text not null,
  record_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);

alter table public.sync_records enable row level security;
alter table public.sync_operation_receipts enable row level security;

revoke all on public.sync_records from anon, authenticated;
grant select on public.sync_records to authenticated;
create policy "sync: read own records" on public.sync_records
  for select to authenticated using ((select auth.uid()) = user_id);

revoke all on public.sync_operation_receipts from anon, authenticated;

create or replace function public.apply_sync_operation(
  p_module text,
  p_record_id text,
  p_operation_id uuid,
  p_expected_revision bigint,
  p_payload jsonb,
  p_deleted boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_current public.sync_records%rowtype;
  v_revision bigint := 0;
  v_has_record boolean := false;
begin
  if v_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  if p_module is null or p_module !~ '^[a-z][a-z0-9_-]{0,39}$' then
    raise exception 'invalid module' using errcode = '22023';
  end if;
  if p_record_id is null or char_length(p_record_id) not between 1 and 120 then
    raise exception 'invalid record ID' using errcode = '22023';
  end if;
  if p_operation_id is null or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'invalid operation metadata' using errcode = '22023';
  end if;
  if (p_deleted and p_payload is not null) or (not p_deleted and p_payload is null) then
    raise exception 'invalid payload for record state' using errcode = '22023';
  end if;

  -- Serialize writes to one user's record, including the first insert.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text || ':' || p_module || ':' || p_record_id, 0)
  );

  if exists (
    select 1 from public.sync_operation_receipts r
    where r.user_id = v_user_id and r.operation_id = p_operation_id
  ) then
    if not exists (
      select 1 from public.sync_operation_receipts r
      where r.user_id = v_user_id and r.operation_id = p_operation_id
        and r.module = p_module and r.record_id = p_record_id
    ) then
      raise exception 'operation ID reused for another record' using errcode = '22023';
    end if;
    select * into v_current from public.sync_records r
    where r.user_id = v_user_id and r.module = p_module and r.record_id = p_record_id;
    return pg_catalog.jsonb_build_object(
      'status', 'replayed',
      'record', case when found then pg_catalog.to_jsonb(v_current) else null end
    );
  end if;

  select * into v_current from public.sync_records r
  where r.user_id = v_user_id and r.module = p_module and r.record_id = p_record_id;
  v_has_record := found;
  if v_has_record then v_revision := v_current.revision; end if;

  if v_revision <> p_expected_revision then
    return pg_catalog.jsonb_build_object(
      'status', 'conflict',
      'record', case when v_has_record then pg_catalog.to_jsonb(v_current) else null end
    );
  end if;

  insert into public.sync_records as current_record
    (user_id, module, record_id, revision, payload, deleted, updated_at, last_operation_id)
  values
    (v_user_id, p_module, p_record_id, v_revision + 1, p_payload, p_deleted,
     pg_catalog.clock_timestamp(), p_operation_id)
  on conflict (user_id, module, record_id) do update set
    revision = excluded.revision,
    payload = excluded.payload,
    deleted = excluded.deleted,
    updated_at = excluded.updated_at,
    last_operation_id = excluded.last_operation_id
  returning current_record.* into v_current;

  insert into public.sync_operation_receipts (user_id, operation_id, module, record_id)
  values (v_user_id, p_operation_id, p_module, p_record_id);

  return pg_catalog.jsonb_build_object('status', 'applied', 'record', pg_catalog.to_jsonb(v_current));
end;
$$;

revoke all on function public.apply_sync_operation(text, text, uuid, bigint, jsonb, boolean)
  from public, anon;
grant execute on function public.apply_sync_operation(text, text, uuid, bigint, jsonb, boolean)
  to authenticated;
