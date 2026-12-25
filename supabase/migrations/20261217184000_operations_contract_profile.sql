-- 送运营的报文补上合同资料里已有、之前没带的栏：客户联系人姓名 / 职位 / 电话 / 邮箱、公司地址、合同服务结束日期。
-- 运营系统把这些铺到客户信息和项目信息上。已送出的交接报文变了就重新入队补发一次。

create or replace function crm_allocation.enqueue_operations_assignment(p_assignment_id uuid)
returns void language sql volatile set search_path = '' as $$
  insert into crm_allocation.operations_deliveries as current (handoff_id, payload)
  select h.id, jsonb_build_object(
    'id', h.id, 'dealId', coalesce(a.lead_id, a.history_id),
    'source', case when a.lead_id is not null then 'lead' else 'history' end,
    'scopeVersion', h.scope_version, 'active', h.active,
    'department', jsonb_build_object('id', d.id, 'name', d.name), 'services', mapped.services,
    'company', display.names->>'company',
    'contractNumber', coalesce(form.finance->>'contractNumber', form.data->>'contractNumber'),
    'handoffOn', coalesce(crm_allocation.operations_date(form.data->>'handoffOn'), ''),
    'needs', coalesce(form.data->>'needs', ''), 'attachments', form.attachments,
    'payment', coalesce(nullif(form.finance->>'actualPayment',''), nullif(form.data->>'actualPayment',''), '待财务确认'),
    'finance', jsonb_strip_nulls(jsonb_build_object('legalName', nullif(btrim(form.finance->>'legalName'),'')))
      || case when receipt.received_on is not null and receipt.amount ~ '^(?=.*[1-9])[0-9]{1,14}(\.[0-9]{1,2})?$'
                  and receipt.currency ~ '^[A-Z]{3}$'
           then jsonb_build_object('receivedOn', receipt.received_on, 'receivedAmount', receipt.amount,
             'currency', receipt.currency, 'actualPayment', receipt.received_on)
           else '{}'::jsonb end
  ) || jsonb_strip_nulls(jsonb_build_object(
    'mainlandCompanyName', display.names->>'mainlandCompanyName',
    'hongKongCompanyName', display.names->>'hongKongCompanyName',
    'contractCurrency', case when form.data->>'currency' in ('CNY', 'USD') then form.data->>'currency' end,
    'parentDealId', l.parent_lead_id,
    'contractKind', case when l.parent_lead_id is not null then 'addon' when a.lead_id is not null then 'initial' end,
    'serviceStartsOn', crm_allocation.operations_date(form.data->>'serviceStartsOn'),
    'serviceEndsOn', crm_allocation.operations_date(form.data->>'serviceEndsOn'),
    'signedOn', crm_allocation.operations_date(form.data->>'signedOn'),
    'expectedPaymentOn', crm_allocation.operations_date(form.data->>'expectedPaymentOn'),
    'actualPayment', nullif(btrim(form.data->>'actualPayment'), ''),
    'salesperson', nullif(btrim(form.data->>'salesperson'), ''),
    'shortName', nullif(btrim(form.data->>'shortName'), ''),
    'website', nullif(btrim(form.data->>'website'), ''),
    'category', nullif(btrim(form.data->>'category'), ''),
    'contactName', nullif(btrim(form.data->>'contactName'), ''),
    'contactTitle', nullif(btrim(form.data->>'contactTitle'), ''),
    'phone', nullif(btrim(form.data->>'phone'), ''),
    'email', nullif(btrim(form.data->>'email'), ''),
    'address', nullif(btrim(form.data->>'address'), ''),
    'cooperation', nullif(btrim(form.data->>'cooperation'), ''),
    'baseFee', nullif(btrim(form.data->>'baseFee'), ''),
    'serviceFees', nullif(btrim(form.data->>'serviceFees'), ''),
    'spendRatio', nullif(btrim(form.data->>'spendRatio'), ''),
    'bonusAmount', nullif(btrim(form.data->>'bonusAmount'), ''),
    'bonusTerms', nullif(btrim(form.data->>'bonusTerms'), ''),
    'attachmentStatus', case when form.data->>'attachmentStatus' = 'none'
      and jsonb_array_length(form.attachments) = 0 then 'none' end
  ))
  from crm_allocation.assignments a
  join crm_allocation.handoffs h on h.assignment_id = a.id
  join public.ops_departments d on d.id = h.department_id
  left join public.leads l on l.id = a.lead_id
  left join public.deal_contract_submissions s on s.lead_id = a.lead_id
  left join public.deal_history_records r on r.id = a.history_id
  left join crm_allocation.history_submissions hs on hs.history_id = a.history_id
  -- Legacy spreadsheet finance remains available in CRM for reference.
  cross join lateral (select coalesce(s.submitted, hs.data) as data,
    case when s.finance_confirmed_at is not null then s.finance else '{}'::jsonb end as finance,
    coalesce(s.submitted_attachments, hs.attachments, '[]'::jsonb) as attachments) form
  cross join lateral (select crm_allocation.customer_display_names(coalesce(l.name, r.raw_values->>7), form.data) as names) display
  cross join lateral (select crm_allocation.operations_date(form.finance->>'receivedOn') as received_on,
    form.finance->>'receivedAmount' as amount, form.finance->>'currency' as currency) receipt
  cross join lateral (select crm_allocation.operations_service_names(h.service_ids) as services) mapped
  left join crm_allocation.operations_deliveries previous on previous.handoff_id = h.id
  where a.id = p_assignment_id and crm_allocation.operations_assignment_current(a.id)
    and (previous.handoff_id is not null or (h.active and crm_allocation.operations_in_scope(a.lead_id,a.submitted_at)
      and crm_allocation.operations_department_allowed(h.department_id)))
    and jsonb_array_length(mapped.services) = cardinality(h.service_ids)
  on conflict (handoff_id) do update
  set payload = excluded.payload, version = current.version + 1, state = 'queued',
      attempts = 0, due_at = now(), lease_token = null, last_error = null
  where current.payload is distinct from excluded.payload;
$$;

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
