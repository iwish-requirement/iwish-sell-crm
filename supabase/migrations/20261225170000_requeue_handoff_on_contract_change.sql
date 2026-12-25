-- 已确认的合同正文、历史成交正文再改时，重推已经交给运营系统的交接单。
-- 草稿在 deal_contract_submissions.draft，不进 submitted，不重推。
-- 只重推当前分配里已经有投递记录的工单，避免历史成交补资料时新开客户。
-- enqueue 仅在 payload 不同时加版本并回到 queued，正文没变是空操作。
-- 运营系统收到更高版本后，旧正文留在 local.crm_handoff_versions。

create or replace function crm_allocation.queue_operations_contract()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.submitted is null then
    return null;
  end if;
  if tg_op = 'UPDATE' and old.submitted is not distinct from new.submitted then
    return null;
  end if;
  perform crm_allocation.enqueue_operations_assignment(a.id)
  from crm_allocation.assignments a
  where a.lead_id = new.lead_id
    and exists (
      select 1 from crm_allocation.handoffs h
      join crm_allocation.operations_deliveries d on d.handoff_id = h.id
      where h.assignment_id = a.id
    );
  return null;
end;
$$;

drop trigger if exists queue_operations_contract on public.deal_contract_submissions;
create trigger queue_operations_contract
after insert or update of submitted on public.deal_contract_submissions
for each row
execute function crm_allocation.queue_operations_contract();

create or replace function crm_allocation.queue_operations_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
     and old.data is not distinct from new.data
     and old.finance is not distinct from new.finance
     and old.attachments is not distinct from new.attachments then
    return null;
  end if;
  perform crm_allocation.enqueue_operations_assignment(a.id)
  from crm_allocation.assignments a
  where a.history_id = new.history_id
    and exists (
      select 1 from crm_allocation.handoffs h
      join crm_allocation.operations_deliveries d on d.handoff_id = h.id
      where h.assignment_id = a.id
    );
  return null;
end;
$$;

drop trigger if exists queue_operations_history on crm_allocation.history_submissions;
create trigger queue_operations_history
after insert or update of data, finance, attachments on crm_allocation.history_submissions
for each row
execute function crm_allocation.queue_operations_history();

-- 已经填进合同、还没进当前交接单的结束日和失效日，随这次迁移推一次。正文相同的不升版本。
do $$
declare
  item record;
begin
  for item in
    select distinct a.id
    from crm_allocation.assignments a
    join crm_allocation.handoffs h on h.assignment_id = a.id
    join crm_allocation.operations_deliveries d on d.handoff_id = h.id
    where crm_allocation.operations_assignment_current(a.id)
    order by a.id
  loop
    perform crm_allocation.enqueue_operations_assignment(item.id);
  end loop;
end;
$$;
