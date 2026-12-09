-- 回滚 20261209100000_operations_system_ids：恢复 accept_operations_staffing 与 summary 的上一版定义（20261126120000 / 20261125100000）。
-- 已存进名单 jsonb 和历史里的 systemClientId / systemProjectIds 保留不删（旧函数不读它们，无害）；需要清除时另行评估。
begin;

create or replace function crm_allocation.accept_operations_staffing(p_handoff_id uuid,p_department_id uuid,p_body jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  delivery crm_allocation.operations_deliveries;
  handoff crm_allocation.handoffs;
  accepted_version bigint;
  incoming_version bigint := (p_body->>'version')::bigint;
begin
  if not crm_allocation.operations_enabled() then return jsonb_build_object('error','OPS_INTEGRATION_DISABLED'); end if;
  select * into delivery from crm_allocation.operations_deliveries where handoff_id = p_handoff_id for update;
  select * into handoff from crm_allocation.handoffs where id = p_handoff_id;
  if delivery.handoff_id is null or not handoff.active or handoff.department_id <> p_department_id
    or not crm_allocation.operations_assignment_current(handoff.assignment_id)
    or not exists (
      select 1 from crm_allocation.assignments a where a.id = handoff.assignment_id
        and crm_allocation.operations_in_scope(a.lead_id,a.submitted_at)
    )
    or handoff.scope_version is distinct from (p_body->>'scopeVersion')::bigint
  then return jsonb_build_object('error','HANDOFF_SCOPE_CONFLICT'); end if;
  if delivery.receipt_scope is distinct from handoff.scope_version then
    return jsonb_build_object('error','HANDOFF_RECEIPT_PENDING');
  end if;
  if delivery.work_order_id is distinct from p_body->>'workOrderId' then
    return jsonb_build_object('error','HANDOFF_SCOPE_CONFLICT');
  end if;

  -- 选填服务没人时运营系统不回传这一行（iWish 2026-11-26「按项目的合作渠道判断，合作渠道里有的必填，没有的选填」）：
  -- 名单里的服务只要都属于这张交接、至少一项即可，不再要求和交接的服务完全一致。
  if jsonb_array_length(coalesce(p_body->'staffing', '[]'::jsonb)) = 0
    or exists (select 1 from jsonb_array_elements(p_body->'staffing') x
               where not ((x->>'serviceId') = any(handoff.service_ids)))
  then return jsonb_build_object('error','HANDOFF_SERVICES_CONFLICT'); end if;

  if (delivery.staffing->>'scopeVersion')::integer = handoff.scope_version then
    accepted_version := (delivery.staffing->>'version')::bigint;
    if incoming_version = accepted_version and delivery.staffing is distinct from p_body then
      return jsonb_build_object('error','STAFFING_VERSION_CONFLICT');
    end if;
    if incoming_version <= accepted_version then return jsonb_build_object('accepted',true,'version',accepted_version); end if;
  end if;
  update crm_allocation.operations_deliveries set staffing = p_body where handoff_id = p_handoff_id;
  insert into crm_allocation.operations_staffing_history (handoff_id, version, body)
  values (p_handoff_id, incoming_version, p_body) on conflict (handoff_id, version) do nothing;
  return jsonb_build_object('accepted',true,'version',incoming_version);
end;
$$;


create or replace function crm_allocation.summary(p_source text, p_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('revision', a.revision, 'assignedAt', a.submitted_at, 'handoffs', coalesce((
      select jsonb_agg(jsonb_build_object('id', h.id, 'departmentId', d.id, 'departmentName', d.name, 'services', h.service_ids)
        || case when delivery.handoff_id is not null then jsonb_build_object(
          'delivery', delivery.state, 'deliveryAttempts', delivery.attempts,
          'workOrderId', case when delivery.receipt_scope = h.scope_version then delivery.work_order_id end,
          'staffing', case when (delivery.staffing->>'scopeVersion')::integer = h.scope_version
             and crm_allocation.operations_assignment_current(a.id) then delivery.staffing - array['handoffId','departmentId','workOrderId','scopeVersion','version'] end,
          'staffingHistory', coalesce((
            select jsonb_agg(jsonb_build_object('version', sh.version, 'acceptedAt', sh.accepted_at,
              'scopeVersion', (sh.body->>'scopeVersion')::integer,
              'projectLead', sh.body->'projectLead', 'staffing', sh.body->'staffing') order by sh.version desc)
            from crm_allocation.operations_staffing_history sh where sh.handoff_id = h.id), '[]'::jsonb)
        ) else '{}'::jsonb end order by d.name, d.id)
      from crm_allocation.handoffs h join public.ops_departments d on d.id = h.department_id
      left join crm_allocation.operations_deliveries delivery on delivery.handoff_id = h.id
      where h.assignment_id = a.id and h.active
    ), '[]'::jsonb))
    from crm_allocation.assignments a
    where (p_source = 'lead' and a.lead_id = p_id) or (p_source = 'history' and a.history_id = p_id)
  ), '{"revision":0,"handoffs":[]}'::jsonb);
$$;

commit;
