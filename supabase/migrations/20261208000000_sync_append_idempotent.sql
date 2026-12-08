-- A screen retries a POST with the same (client, cid) when the response is lost. Append that
-- action once. Re-run this in the Supabase SQL editor if sync_append was created before this change.

create unique index if not exists sync_log_client_cid on public.sync_log (ns, client, cid);

create or replace function public.sync_append(p_ns text, p_client text, p_cid integer, p_action jsonb, p_keep integer)
returns bigint language plpgsql as $$
declare s bigint;
begin
  select l.seq into s from public.sync_log l
    where l.ns = p_ns and l.client = p_client and l.cid = p_cid;
  if s is not null then
    return s;
  end if;

  update public.sync_hub set seq = seq + 1, updated_at = now() where ns = p_ns returning seq into s;
  if s is null then raise exception 'sync hub % is not initialised', p_ns; end if;
  insert into public.sync_log (ns, seq, client, cid, action) values (p_ns, s, p_client, p_cid, p_action);
  if s % 100 = 0 then delete from public.sync_log where ns = p_ns and seq <= s - p_keep; end if;
  return s;
exception when unique_violation then
  select l.seq into s from public.sync_log l
    where l.ns = p_ns and l.client = p_client and l.cid = p_cid;
  return s;
end $$;

grant execute on function public.sync_append(text, text, integer, jsonb, integer) to service_role;
