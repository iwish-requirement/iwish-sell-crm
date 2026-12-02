-- 续约推单（iWish 运营系统 2026-12-02，用户定「请 CRM 会话加」，客户接入第三批「CRM 续约接上新服务期」）。
-- 1. 合同资料加「合同服务结束日期」serviceEndsOn（选填；填了要是日期且不早于开始日期）。新签 / 追加 / 续约都送运营。
-- 2. 已成交客户可以建「续约」：和追加合同一样挂在首签线索下（parent_lead_id），leads.contract_kind = 'renewal'；
--    预填上一期合同的公司、联系人、服务板块、合作模式，新服务期开始日 = 上一期结束日 + 1（上一期没填结束日就不预填）。
-- 3. 送运营：续约单 source = contractKind = 'renewal'，带 parentDealId（首签）、renewsHandoffId（同部门上一张工单）、
--    renewsContractNumber（上一期合同号）、serviceStartsOn / serviceEndsOn。其余字段和新签单一样。
-- 上线顺序：先上运营系统接收端（放开 source = renewal），再跑本迁移。

alter table public.leads add column if not exists contract_kind text;
alter table public.leads drop constraint if exists leads_contract_kind_check;
alter table public.leads add constraint leads_contract_kind_check
  check (contract_kind is null or (contract_kind = 'renewal' and parent_lead_id is not null));

create or replace function public.rpc_deal_contract_submission_save(
  p_lead_id uuid, p_data jsonb, p_attachments jsonb, p_version integer, p_confirm boolean
)
returns public.deal_contract_submissions language plpgsql security definer set search_path = ''
as $$
declare
  v_row public.deal_contract_submissions;
  v_allowed constant text[] := array[
    'signedOn','expectedPaymentOn','actualPayment','handoffOn','serviceStartsOn','serviceEndsOn','salesperson','companyName','shortName',
    'mainlandCompanyName','hongKongCompanyName',
    'contractNumber','website','category','contactName','contactTitle','phone','email','cooperation',
    'baseFee','serviceFees','spendRatio','bonusAmount','bonusTerms','bonusTermsHtml','services','needs','address','currency','attachmentStatus'
  ];
  v_required constant text[] := array[
    'signedOn','expectedPaymentOn','actualPayment','handoffOn','serviceStartsOn','salesperson',
    'mainlandCompanyName','hongKongCompanyName',
    'contractNumber','website','category','contactName','contactTitle','phone','email','cooperation',
    'baseFee','serviceFees','needs','address','currency'
  ];
  v_choices constant jsonb := '{
    "performance":["google","meta","criteo","bing","pinterest","tiktok","ctv"],
    "brand":["influencer","social","edm","pr","full_service"],
    "seo":["seo","sem"],
    "website":[],
    "creative":[]
  }';
  v_key text;
  v_value jsonb;
  v_attachment jsonb;
  v_path text;
  v_effective jsonb;
  v_submission jsonb;
  v_ratio text;
begin
  perform 1 from public.leads where id = p_lead_id for update;
  if not iwish.can_access_deal_contract_submission(p_lead_id, true) then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:deal_contract_submission';
  end if;

  select * into v_row from public.deal_contract_submissions where lead_id = p_lead_id for update;
  if coalesce(v_row.version, 0) is distinct from p_version then
    raise exception using errcode = '40001', message = 'ERR_CONFLICT:deal_contract_submission';
  end if;

  if jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text) > 65536
    or jsonb_typeof(p_attachments) is distinct from 'array' or octet_length(p_attachments::text) > 65536
  then raise exception 'ERR_VALIDATION:deal_contract_payload'; end if;
  for v_key, v_value in select key, value from jsonb_each(p_data) loop
    if not v_key = any(v_allowed) or (v_key <> 'services' and jsonb_typeof(v_value) <> 'string')
      then raise exception 'ERR_VALIDATION:deal_contract_field'; end if;
  end loop;

  -- Preserve split company fields when an older client saves an unrelated draft edit.
  p_data := jsonb_strip_nulls(jsonb_build_object(
    'mainlandCompanyName', v_row.draft->'mainlandCompanyName',
    'hongKongCompanyName', v_row.draft->'hongKongCompanyName'
  )) || p_data;
  if nullif(btrim(p_data->>'mainlandCompanyName'), '') is not null then
    -- Keep the existing queue and integration display field compatible.
    p_data := p_data || jsonb_build_object('companyName', btrim(p_data->>'mainlandCompanyName'));
  end if;
  if coalesce(p_data->>'currency', '') not in ('', 'CNY', 'USD') then
    raise exception 'ERR_VALIDATION:deal_contract_currency';
  end if;
  if v_row.finance->>'currency' in ('CNY', 'USD') then
    p_data := p_data || jsonb_build_object('currency', v_row.finance->>'currency');
  end if;

  if jsonb_typeof(p_data->'services') is distinct from 'object' then
    raise exception 'ERR_VALIDATION:deal_contract_services';
  end if;
  for v_key, v_value in select key, value from jsonb_each(p_data->'services') loop
    if not (v_choices ? v_key) or jsonb_typeof(v_value) <> 'array' or not (v_choices->v_key @> v_value)
      then raise exception 'ERR_VALIDATION:deal_contract_services'; end if;
    if p_confirm and jsonb_array_length(v_choices->v_key) > 0 and jsonb_array_length(v_value) = 0
      then raise exception 'ERR_VALIDATION:deal_contract_services'; end if;
  end loop;

  for v_attachment in select value from jsonb_array_elements(p_attachments) loop
    v_path := v_attachment->>'path';
    if v_path is null or split_part(v_path, '/', 1) <> p_lead_id::text
      or length(btrim(coalesce(v_attachment->>'name', ''))) not between 1 and 255
      or octet_length(v_attachment::text) > 1500
    then raise exception 'ERR_VALIDATION:deal_contract_attachment'; end if;
    perform 1 from storage.objects where bucket_id = 'deal-contract-materials' and name = v_path for key share;
    if not found then raise exception 'ERR_VALIDATION:deal_contract_attachment'; end if;
  end loop;

  -- Older clients omit this field. Keep a saved answer unless explicitly cleared or replaced with a file.
  if p_data ? 'attachmentStatus' and p_data->>'attachmentStatus' not in ('', 'none') then
    raise exception 'ERR_VALIDATION:deal_contract_attachment_status';
  end if;
  if jsonb_array_length(p_attachments) = 0
     and coalesce(p_data->>'attachmentStatus', v_row.draft->>'attachmentStatus') = 'none' then
    p_data := p_data || '{"attachmentStatus":"none"}'::jsonb;
  else
    p_data := p_data - 'attachmentStatus';
  end if;

  -- Keep the plain terms readable by existing clients. Older clients do not send the HTML field.
  if p_data->>'cooperation' = 'base_bonus' and nullif(btrim(p_data->>'bonusTerms'), '') is not null then
    if not (p_data ? 'bonusTermsHtml') and v_row.draft ? 'bonusTermsHtml'
       and btrim(p_data->>'bonusTerms') = btrim(v_row.draft->>'bonusTerms') then
      p_data := p_data || jsonb_build_object('bonusTermsHtml', v_row.draft->>'bonusTermsHtml');
    end if;
    if char_length(p_data->>'bonusTermsHtml') > 20000 then
      raise exception 'ERR_VALIDATION:deal_bonus_terms_html';
    end if;
  else
    p_data := p_data - 'bonusTermsHtml';
  end if;
  if p_data->>'bonusTermsHtml' = '' then p_data := p_data - 'bonusTermsHtml'; end if;

  if p_confirm then
    v_effective := p_data || coalesce(v_row.finance, '{}'::jsonb);
    foreach v_key in array v_required loop
      if nullif(btrim(v_effective->>v_key), '') is null then raise exception 'ERR_VALIDATION:deal_contract_required'; end if;
    end loop;
    if p_data->'services' = '{}'::jsonb
       or (jsonb_array_length(p_attachments) = 0 and p_data->>'attachmentStatus' is distinct from 'none')
      then raise exception 'ERR_VALIDATION:deal_contract_required'; end if;
    if v_effective->>'cooperation' not in ('fixed_quarter', 'spend_ratio', 'base_bonus')
      or coalesce(p_data->>'currency', '') not in ('CNY', 'USD')
      or v_effective->>'email' !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      or (v_effective->>'website' <> '暂无网站'
        and v_effective->>'website' !~ '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*$')
    then raise exception 'ERR_VALIDATION:deal_contract_format'; end if;
    if v_effective->>'baseFee' !~ '^[0-9]{1,14}(\.[0-9]{1,2})?$'
      then raise exception 'ERR_VALIDATION:deal_contract_amount'; end if;
    v_submission := p_data;
    if v_effective->>'cooperation' = 'base_bonus' then
      if coalesce(v_effective->>'bonusAmount', '') !~ '^[0-9]{1,14}(\.[0-9]{1,2})?$'
        or nullif(btrim(v_effective->>'bonusTerms'), '') is null
        then raise exception 'ERR_VALIDATION:deal_contract_bonus'; end if;
    else
      v_submission := v_submission - array['bonusAmount','bonusTerms','bonusTermsHtml'];
    end if;
    if v_effective->>'cooperation' = 'spend_ratio' then
      v_ratio := btrim(coalesce(v_effective->>'spendRatio', ''));
      if v_ratio !~ '^([0-9]+(\.[0-9]+)?|\.[0-9]+)$' then
        raise exception 'ERR_VALIDATION:deal_contract_spend_ratio';
      end if;
      if v_ratio::numeric <= 0 or v_ratio::numeric > 100 then
        raise exception 'ERR_VALIDATION:deal_contract_spend_ratio';
      end if;
    else
      v_submission := v_submission - 'spendRatio';
    end if;
    foreach v_key in array array['signedOn','expectedPaymentOn','handoffOn','serviceStartsOn'] loop
      if v_effective->>v_key !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        then raise exception 'ERR_VALIDATION:deal_contract_date'; end if;
      perform (v_effective->>v_key)::date;
    end loop;
    -- 合同服务结束日期选填；填了就要是日期，且不早于开始日期。
    if nullif(btrim(v_effective->>'serviceEndsOn'), '') is not null then
      if v_effective->>'serviceEndsOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or (v_effective->>'serviceEndsOn')::date < (v_effective->>'serviceStartsOn')::date
        then raise exception 'ERR_VALIDATION:deal_contract_date'; end if;
    else
      v_submission := v_submission - 'serviceEndsOn';
    end if;
  end if;

  insert into public.deal_contract_submissions as d (
    lead_id, draft, draft_attachments, submitted, submitted_attachments, submitted_at, submitted_by
  ) values (
    p_lead_id, p_data, p_attachments,
    v_submission,
    case when p_confirm then p_attachments else '[]'::jsonb end,
    case when p_confirm then now() end,
    case when p_confirm then auth.uid() end
  )
  on conflict (lead_id) do update set
    draft = excluded.draft,
    draft_attachments = excluded.draft_attachments,
    submitted = case when p_confirm then excluded.submitted else d.submitted end,
    submitted_attachments = case when p_confirm then excluded.submitted_attachments else d.submitted_attachments end,
    submitted_at = case when p_confirm then excluded.submitted_at else d.submitted_at end,
    submitted_by = case when p_confirm then excluded.submitted_by else d.submitted_by end,
    version = d.version + 1,
    updated_at = now()
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.rpc_deal_renewal_create(p_parent_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_parent public.leads;
  v_root public.leads;
  v_seq integer;
  v_id uuid;
  v_prev jsonb;
  v_prefill jsonb;
  v_next_start text;
begin
  if not iwish.can_access_deal_contract_submission(p_parent_id, true) then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:deal_renewal';
  end if;
  select * into v_parent from public.leads where id = p_parent_id;
  select * into v_root from public.leads where id = coalesce(v_parent.parent_lead_id, v_parent.id) for update;
  if v_root.id is null or coalesce(v_root.is_deleted, false) or v_root.status <> 'closed' or v_root.close_result not in ('won', '成交') then
    raise exception 'ERR_VALIDATION:deal_renewal_parent';
  end if;
  select count(*) + 1 into v_seq from public.leads where parent_lead_id = v_root.id and contract_kind = 'renewal';

  insert into public.leads (
    team_id, owner_id, created_by, name, source, stage, status, close_result, close_reason,
    customer_name, customer_phone, customer_email, address, wechat, customer_grade,
    source_level1, source_level2, responsibility_type, website, product_category,
    customer_attribute, follow_up_stage, allocation_status, parent_lead_id, contract_kind
  ) values (
    v_root.team_id, v_root.owner_id, auth.uid(), v_root.name || ' · 续约 ' || v_seq, v_root.source, 'Won', 'closed', 'won',
    '续约（首签：' || v_root.name || '）',
    v_root.customer_name, v_root.customer_phone, v_root.customer_email, v_root.address, v_root.wechat, v_root.customer_grade,
    v_root.source_level1, v_root.source_level2, v_root.responsibility_type, v_root.website, v_root.product_category,
    v_root.customer_attribute, 'contract_review', 'pending', v_root.id, 'renewal'
  ) returning id into v_id;

  -- 上一期：同一客户（首签及其追加 / 续约）里最近一份已提交的合同；都没提交过就用首签草稿。
  select coalesce(s.submitted, s.draft) into v_prev
  from public.leads l join public.deal_contract_submissions s on s.lead_id = l.id
  where (l.id = v_root.id or l.parent_lead_id = v_root.id) and l.id <> v_id and not coalesce(l.is_deleted, false)
  order by s.submitted_at desc nulls last, (l.id = v_root.id) desc
  limit 1;
  if v_prev->>'serviceEndsOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    v_next_start := ((v_prev->>'serviceEndsOn')::date + 1)::text;
  end if;
  -- 合同号、金额、签约 / 到款 / 对接日期、附件由销售重新填。
  v_prefill := jsonb_strip_nulls(jsonb_build_object(
    'mainlandCompanyName', v_prev->'mainlandCompanyName', 'hongKongCompanyName', v_prev->'hongKongCompanyName',
    'companyName', v_prev->'companyName', 'shortName', v_prev->'shortName', 'salesperson', v_prev->'salesperson',
    'website', v_prev->'website', 'category', v_prev->'category', 'contactName', v_prev->'contactName',
    'contactTitle', v_prev->'contactTitle', 'phone', v_prev->'phone', 'email', v_prev->'email',
    'address', v_prev->'address', 'currency', v_prev->'currency', 'services', v_prev->'services',
    'cooperation', v_prev->'cooperation', 'spendRatio', v_prev->'spendRatio', 'serviceStartsOn', to_jsonb(v_next_start)));
  insert into public.deal_contract_submissions (lead_id, draft) values (v_id, coalesce(v_prefill, '{}'::jsonb));

  perform iwish.audit(auth.uid(), 'deal_renewal_create', 'lead', v_id::text,
    jsonb_build_object('parent_lead_id', v_root.id), jsonb_build_object('name', v_root.name || ' · 续约 ' || v_seq), null);
  return v_id;
end;
$$;
revoke all on function public.rpc_deal_renewal_create(uuid) from public, anon;
grant execute on function public.rpc_deal_renewal_create(uuid) to authenticated;

create or replace function crm_allocation.enqueue_operations_assignment(p_assignment_id uuid)
returns void language sql volatile set search_path = '' as $$
  insert into crm_allocation.operations_deliveries as current (handoff_id, payload)
  select h.id, jsonb_build_object(
    'id', h.id, 'dealId', coalesce(a.lead_id, a.history_id),
    'source', case when l.contract_kind = 'renewal' then 'renewal' when a.lead_id is not null then 'lead' else 'history' end,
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
    'contractKind', case when l.contract_kind = 'renewal' then 'renewal' when l.parent_lead_id is not null then 'addon'
      when a.lead_id is not null then 'initial' end,
    'renewsHandoffId', prior.handoff_id,
    'renewsContractNumber', coalesce(prior.contract_number, earlier.contract_number),
    'serviceStartsOn', crm_allocation.operations_date(form.data->>'serviceStartsOn'),
    'serviceEndsOn', crm_allocation.operations_date(form.data->>'serviceEndsOn'),
    'signedOn', crm_allocation.operations_date(form.data->>'signedOn'),
    'expectedPaymentOn', crm_allocation.operations_date(form.data->>'expectedPaymentOn'),
    'actualPayment', nullif(btrim(form.data->>'actualPayment'), ''),
    'salesperson', nullif(btrim(form.data->>'salesperson'), ''),
    'shortName', nullif(btrim(form.data->>'shortName'), ''),
    'website', nullif(btrim(form.data->>'website'), ''),
    'category', nullif(btrim(form.data->>'category'), ''),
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
  -- 续约：同一客户（首签及其追加 / 续约）里、比这张更早送运营的同部门工单，取最近一张。
  left join lateral (
    select h2.id as handoff_id,
      nullif(btrim(coalesce(s2.finance->>'contractNumber', s2.submitted->>'contractNumber')), '') as contract_number
    from public.leads l2
    join crm_allocation.assignments a2 on a2.lead_id = l2.id
    join crm_allocation.handoffs h2 on h2.assignment_id = a2.id and h2.department_id = h.department_id
    left join public.deal_contract_submissions s2 on s2.lead_id = l2.id
    where l.contract_kind = 'renewal' and l2.id <> l.id and not coalesce(l2.is_deleted, false)
      and (l2.id = l.parent_lead_id or l2.parent_lead_id = l.parent_lead_id) and a2.submitted_at < a.submitted_at
    order by a2.submitted_at desc limit 1
  ) prior on true
  -- 同部门没有上一期工单时，合同号退回同一客户最近一份已提交的合同。
  left join lateral (
    select nullif(btrim(coalesce(s3.finance->>'contractNumber', s3.submitted->>'contractNumber')), '') as contract_number
    from public.leads l3
    join public.deal_contract_submissions s3 on s3.lead_id = l3.id and s3.submitted_at is not null
    where l.contract_kind = 'renewal' and l3.id <> l.id and not coalesce(l3.is_deleted, false)
      and (l3.id = l.parent_lead_id or l3.parent_lead_id = l.parent_lead_id) and s3.submitted_at < a.submitted_at
    order by s3.submitted_at desc limit 1
  ) earlier on true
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
