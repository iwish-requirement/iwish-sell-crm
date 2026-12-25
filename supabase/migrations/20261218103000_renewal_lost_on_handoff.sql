-- 续费中心「不再续费」补失效日期。没有这一天不能保存为不再续费，也不推给运营系统。
-- 有日期时，该成交已有的交接单重送一版，报文带 renewalStatus=lost、lostReason、lostOn。
-- 改回其他状态时去掉这三项并重送。不写退款金额，不写暂停区间。

alter table public.crm_renewal_records
  add column if not exists lost_on date;

comment on column public.crm_renewal_records.lost_on is
  '不再续费的失效日期。状态不是 lost 时为空。没有这一天不推给运营系统。';

create or replace function public.rpc_renewal_record_upsert(p_lead_id uuid, p_payload jsonb)
returns public.crm_renewal_records language plpgsql security definer set search_path = '' as $$
declare
  v_can_manage boolean := iwish.has_permission(auth.uid(), 'contracts.manage');
  v_existing public.crm_renewal_records;
  v_status text;
  v_expected_date date;
  v_account_currency text;
  v_spend numeric(14,2);
  v_settlement text;
  v_sales_note text;
  v_contract_followup text;
  v_lost_reason text;
  v_lost_on date;
  v_prev_lost_on date;
  v_prev_status text;
  v_prev_reason text;
  v_received_amount numeric(14,2);
  v_received_currency text;
  v_received_at date;
  v_judgment_source text;
  v_result public.crm_renewal_records;
begin
  if auth.uid() is null or not iwish.can_access_deal_contract_submission(p_lead_id, true) then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:renewal_record';
  end if;

  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'ERR_VALIDATION:renewal_payload';
  end if;

  select * into v_existing from public.crm_renewal_records where lead_id = p_lead_id for update;

  v_status := coalesce(nullif(btrim(p_payload->>'renewalStatus'), ''), coalesce(v_existing.renewal_status, 'pending'));
  if v_status not in ('pending', 'following', 'at_risk', 'renewed', 'lost', 'legacy') then
    raise exception 'ERR_VALIDATION:renewal_status';
  end if;

  if v_status = 'renewed' and coalesce(v_existing.renewal_status, 'pending') <> 'renewed' and not v_can_manage then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:manual_renewal_close';
  end if;

  if nullif(btrim(coalesce(p_payload->>'expectedRenewalDate', '')), '') is not null then
    if btrim(p_payload->>'expectedRenewalDate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'ERR_VALIDATION:expected_renewal_date';
    end if;
    v_expected_date := btrim(p_payload->>'expectedRenewalDate')::date;
  elsif p_payload ? 'expectedRenewalDate' then
    v_expected_date := null;
  else
    v_expected_date := v_existing.expected_renewal_date;
  end if;

  if p_payload ? 'accountCurrency' then
    v_account_currency := nullif(upper(btrim(coalesce(p_payload->>'accountCurrency', ''))), '');
    if v_account_currency is not null and v_account_currency not in ('CNY', 'USD') then
      raise exception 'ERR_VALIDATION:account_currency';
    end if;
  else
    v_account_currency := v_existing.account_currency;
  end if;

  if p_payload ? 'nonQuarterlySpendUsd' then
    if nullif(btrim(coalesce(p_payload->>'nonQuarterlySpendUsd', '')), '') is null then
      v_spend := null;
    elsif btrim(p_payload->>'nonQuarterlySpendUsd') !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$' then
      raise exception 'ERR_VALIDATION:non_quarterly_spend_usd';
    else
      v_spend := btrim(p_payload->>'nonQuarterlySpendUsd')::numeric(14,2);
    end if;
  else
    v_spend := v_existing.non_quarterly_spend_usd;
  end if;

  v_settlement := case when p_payload ? 'adAccountSettlementMethod'
    then nullif(btrim(coalesce(p_payload->>'adAccountSettlementMethod', '')), '')
    else v_existing.ad_account_settlement_method end;
  v_sales_note := case when p_payload ? 'salesNote'
    then nullif(btrim(coalesce(p_payload->>'salesNote', '')), '')
    else v_existing.sales_note end;
  v_contract_followup := case when p_payload ? 'contractFollowup'
    then nullif(btrim(coalesce(p_payload->>'contractFollowup', '')), '')
    else v_existing.contract_followup end;
  v_lost_reason := case when p_payload ? 'lostReason'
    then nullif(btrim(coalesce(p_payload->>'lostReason', '')), '')
    else v_existing.lost_reason end;
  v_prev_lost_on := v_existing.lost_on;
  v_prev_status := v_existing.renewal_status;
  v_prev_reason := v_existing.lost_reason;
  if v_status = 'lost' then
    if p_payload ? 'lostOn' then
      if nullif(btrim(coalesce(p_payload->>'lostOn', '')), '') is null then
        v_lost_on := null;
      elsif btrim(p_payload->>'lostOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'ERR_VALIDATION:lost_on';
      else
        v_lost_on := btrim(p_payload->>'lostOn')::date;
      end if;
    else
      v_lost_on := v_existing.lost_on;
    end if;
    if v_lost_on is null then
      raise exception 'ERR_VALIDATION:lost_on';
    end if;
  else
    v_lost_on := null;
    v_lost_reason := null;
  end if;

  if v_can_manage then
    if p_payload ? 'receivedAmount' then
      if nullif(btrim(coalesce(p_payload->>'receivedAmount', '')), '') is null then
        v_received_amount := null;
      elsif btrim(p_payload->>'receivedAmount') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' then
        raise exception 'ERR_VALIDATION:received_amount';
      else
        v_received_amount := btrim(p_payload->>'receivedAmount')::numeric(14,2);
      end if;
    else
      v_received_amount := v_existing.received_amount;
    end if;

    if p_payload ? 'receivedCurrency' then
      v_received_currency := nullif(upper(btrim(coalesce(p_payload->>'receivedCurrency', ''))), '');
      if v_received_currency is not null and v_received_currency not in ('CNY', 'USD') then
        raise exception 'ERR_VALIDATION:received_currency';
      end if;
    else
      v_received_currency := v_existing.received_currency;
    end if;

    if p_payload ? 'receivedAt' then
      if nullif(btrim(coalesce(p_payload->>'receivedAt', '')), '') is null then
        v_received_at := null;
      elsif btrim(p_payload->>'receivedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'ERR_VALIDATION:received_at';
      else
        v_received_at := btrim(p_payload->>'receivedAt')::date;
      end if;
    else
      v_received_at := v_existing.received_at;
    end if;
  else
    v_received_amount := v_existing.received_amount;
    v_received_currency := v_existing.received_currency;
    v_received_at := v_existing.received_at;
  end if;

  v_judgment_source := case
    when v_existing.judgment_source = 'auto_contract' and v_status = 'renewed' then 'auto_contract'
    else 'manual'
  end;

  insert into public.crm_renewal_records (
    lead_id, expected_renewal_date, account_currency, non_quarterly_spend_usd,
    ad_account_settlement_method, renewal_status, judgment_source,
    sales_note, contract_followup, lost_reason, lost_on,
    received_amount, received_currency, received_at,
    updated_by, updated_at
  ) values (
    p_lead_id, v_expected_date, v_account_currency, v_spend,
    v_settlement, v_status, v_judgment_source,
    v_sales_note, v_contract_followup, v_lost_reason, v_lost_on,
    v_received_amount, v_received_currency, v_received_at,
    auth.uid(), now()
  )
  on conflict (lead_id) do update set
    expected_renewal_date = excluded.expected_renewal_date,
    account_currency = excluded.account_currency,
    non_quarterly_spend_usd = excluded.non_quarterly_spend_usd,
    ad_account_settlement_method = excluded.ad_account_settlement_method,
    renewal_status = excluded.renewal_status,
    judgment_source = excluded.judgment_source,
    sales_note = excluded.sales_note,
    contract_followup = excluded.contract_followup,
    lost_reason = excluded.lost_reason,
    lost_on = excluded.lost_on,
    received_amount = excluded.received_amount,
    received_currency = excluded.received_currency,
    received_at = excluded.received_at,
    updated_by = auth.uid(),
    updated_at = now()
  returning * into v_result;

  if (v_status = 'lost' and v_lost_on is not null
      and (v_prev_status is distinct from 'lost' or v_prev_lost_on is distinct from v_lost_on or v_prev_reason is distinct from v_lost_reason))
     or (v_prev_status = 'lost' and v_prev_lost_on is not null and v_status <> 'lost') then
    perform crm_allocation.enqueue_operations_assignment(a.id)
    from crm_allocation.assignments a
    where a.lead_id = p_lead_id
      and crm_allocation.operations_assignment_current(a.id);
  end if;

  perform iwish.audit(
    auth.uid(), 'update_renewal_record', 'lead', p_lead_id::text,
    to_jsonb(v_existing), to_jsonb(v_result), null
  );
  return v_result;
end;
$$;

create or replace function public.rpc_renewal_center_list()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (timezone('Asia/Shanghai', now()))::date;
  v_rows jsonb;
begin
  if auth.uid() is null or not iwish.has_permission(auth.uid(), 'contracts.read') then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:renewal_center';
  end if;

  with visible_deals as (
    select
      l.id as lead_id,
      coalesce(l.parent_lead_id, l.id) as root_lead_id,
      l.name as lead_name,
      l.owner_id,
      l.contract_kind,
      l.renewed_from_lead_id,
      l.created_at as lead_created_at,
      p.full_name as owner_name,
      s.submitted,
      s.finance,
      s.submitted_at,
      crm_allocation.operations_date(s.submitted->>'signedOn') as signed_on,
      crm_allocation.operations_date(s.submitted->>'serviceStartsOn') as service_starts_on,
      crm_allocation.operations_date(s.submitted->>'serviceEndsOn') as service_ends_on,
      (
        select c.end_date
        from public.contracts c
        where c.lead_id = l.id and c.end_date is not null
        order by c.end_date desc, c.created_at desc
        limit 1
      ) as legacy_contract_end_date,
      r.expected_renewal_date as override_expected_renewal_date,
      r.account_currency,
      r.non_quarterly_spend_usd,
      r.ad_account_settlement_method,
      coalesce(r.renewal_status, 'pending') as renewal_status,
      coalesce(r.judgment_source, 'manual') as judgment_source,
      r.sales_note,
      r.contract_followup,
      r.lost_reason,
      r.lost_on,
      r.renewed_lead_id,
      r.received_amount as record_received_amount,
      r.received_currency as record_received_currency,
      r.received_at as record_received_at,
      r.updated_at as record_updated_at
    from public.leads l
    join public.deal_contract_submissions s on s.lead_id = l.id and s.submitted is not null
    left join public.profiles p on p.id = l.owner_id
    left join public.crm_renewal_records r on r.lead_id = l.id
    where l.status = 'closed'
      and l.close_result in ('won', '成交')
      and not coalesce(l.is_deleted, false)
      and iwish.can_access_deal_contract_submission(l.id, false)
  ),
  root_stats as (
    select
      coalesce(l.parent_lead_id, l.id) as root_lead_id,
      min(coalesce(
        crm_allocation.operations_date(s.submitted->>'serviceStartsOn'),
        crm_allocation.operations_date(s.submitted->>'signedOn')
      )) as first_cooperation_date,
      min(case when l.contract_kind = 'renewal' then l.created_at end) as first_renewal_created_at
    from public.leads l
    join public.deal_contract_submissions s on s.lead_id = l.id and s.submitted is not null
    where not coalesce(l.is_deleted, false)
    group by coalesce(l.parent_lead_id, l.id)
  ),
  linked_renewals as (
    select distinct on (l.renewed_from_lead_id)
      l.renewed_from_lead_id as source_lead_id,
      l.id as child_lead_id,
      coalesce(nullif(btrim(s.finance->>'contractNumber'), ''), nullif(btrim(s.submitted->>'contractNumber'), ''), nullif(btrim(s.draft->>'contractNumber'), '')) as child_contract_number,
      (s.submitted_at is not null) as child_submitted,
      crm_allocation.operations_date(s.finance->>'receivedOn') as child_received_on,
      nullif(btrim(s.finance->>'receivedAmount'), '') as child_received_amount,
      coalesce(nullif(btrim(s.finance->>'currency'), ''), nullif(btrim(s.submitted->>'currency'), '')) as child_received_currency
    from public.leads l
    left join public.deal_contract_submissions s on s.lead_id = l.id
    where l.contract_kind = 'renewal'
      and l.renewed_from_lead_id is not null
      and not coalesce(l.is_deleted, false)
    order by l.renewed_from_lead_id, l.created_at desc
  ),
  ops_depts as (
    select
      d.lead_id,
      coalesce(
        (
          select jsonb_agg(distinct jsonb_build_object('id', od.id, 'name', od.name))
          from crm_allocation.assignments a
          join crm_allocation.handoffs h on h.assignment_id = a.id and h.active
          join public.ops_departments od on od.id = h.department_id
          where a.lead_id = d.lead_id
        ),
        (
          select jsonb_agg(distinct jsonb_build_object('id', od.id, 'name', od.name))
          from public.lead_project_assignments lpa
          join public.ops_departments od on od.id = lpa.department_id
          where lpa.lead_id = d.lead_id
        ),
        '[]'::jsonb
      ) as departments
    from visible_deals d
  ),
  assembled as (
    select
      d.*,
      crm_allocation.customer_display_names(d.lead_name, d.submitted) as customer_names,
      rs.first_cooperation_date,
      case
        when d.contract_kind = 'renewal' then false
        when rs.first_renewal_created_at is not null and rs.first_renewal_created_at < d.lead_created_at then false
        else true
      end as is_first_renewal,
      coalesce(
        d.override_expected_renewal_date,
        case when d.service_ends_on is not null then d.service_ends_on::date end,
        d.legacy_contract_end_date
      ) as expected_renewal_date,
      coalesce(
        d.service_ends_on,
        case when d.legacy_contract_end_date is not null then to_char(d.legacy_contract_end_date, 'YYYY-MM-DD') end
      ) as effective_service_ends_on,
      od.departments as ops_departments,
      lr.child_lead_id as linked_renewal_lead_id,
      lr.child_contract_number as linked_renewal_contract_number,
      coalesce(lr.child_submitted, false) as linked_renewal_submitted,
      (lr.child_received_on is not null and lr.child_received_amount is not null) as linked_renewal_finance_confirmed,
      lr.child_received_amount as linked_renewal_received_amount,
      lr.child_received_currency as linked_renewal_received_currency,
      lr.child_received_on as linked_renewal_received_on,
      iwish.can_access_deal_contract_submission(d.lead_id, true) as can_edit
    from visible_deals d
    left join root_stats rs on rs.root_lead_id = d.root_lead_id
    left join ops_depts od on od.lead_id = d.lead_id
    left join linked_renewals lr on lr.source_lead_id = d.lead_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'leadId', a.lead_id,
      'rootLeadId', a.root_lead_id,
      'companyName', a.customer_names->>'company',
      'mainlandCompanyName', a.customer_names->>'mainlandCompanyName',
      'hongKongCompanyName', a.customer_names->>'hongKongCompanyName',
      'shortName', nullif(btrim(a.submitted->>'shortName'), ''),
      'contractNumber', coalesce(nullif(btrim(a.finance->>'contractNumber'), ''), nullif(btrim(a.submitted->>'contractNumber'), '')),
      'contractKind', coalesce(a.contract_kind, 'initial'),
      'website', nullif(btrim(a.submitted->>'website'), ''),
      'accountCurrency', a.account_currency,
      'cooperationMode', nullif(btrim(a.submitted->>'cooperation'), ''),
      'firstCooperationDate', a.first_cooperation_date,
      'serviceStartsOn', a.service_starts_on,
      'serviceEndsOn', a.effective_service_ends_on,
      'lastCooperationAmount', nullif(btrim(a.submitted->>'baseFee'), ''),
      'renewalCurrency', coalesce(nullif(btrim(a.finance->>'currency'), ''), nullif(btrim(a.submitted->>'currency'), '')),
      'isFirstRenewal', a.is_first_renewal,
      'nonQuarterlySpendUsd', a.non_quarterly_spend_usd,
      'expectedRenewalDate', case when a.expected_renewal_date is not null then to_char(a.expected_renewal_date, 'YYYY-MM-DD') end,
      'month', case when a.expected_renewal_date is not null then to_char(a.expected_renewal_date, 'YYYY-MM') end,
      'daysToRenewal', case when a.expected_renewal_date is not null then (a.expected_renewal_date - v_today) end,
      'salesOwnerId', a.owner_id,
      'salesOwnerName', coalesce(nullif(btrim(a.submitted->>'salesperson'), ''), a.owner_name),
      'services', a.submitted->'services',
      'adAccountSettlementMethod', a.ad_account_settlement_method,
      'renewalStatus', case
        when a.linked_renewal_finance_confirmed then 'renewed'
        else a.renewal_status
      end,
      'judgmentSource', case
        when a.linked_renewal_finance_confirmed then 'auto_contract'
        else a.judgment_source
      end,
      'salesNote', a.sales_note,
      'contractFollowup', a.contract_followup,
      'lostReason', a.lost_reason,
      'lostOn', case when a.lost_on is not null then to_char(a.lost_on, 'YYYY-MM-DD') end,
      'receivedAmount', coalesce(
        case when a.linked_renewal_finance_confirmed and a.linked_renewal_received_amount ~ '^[0-9]+(\.[0-9]+)?$' then a.linked_renewal_received_amount::numeric end,
        a.record_received_amount
      ),
      'receivedCurrency', coalesce(
        case when a.linked_renewal_finance_confirmed then a.linked_renewal_received_currency end,
        a.record_received_currency
      ),
      'receivedAt', coalesce(
        case when a.linked_renewal_finance_confirmed then a.linked_renewal_received_on end,
        case when a.record_received_at is not null then to_char(a.record_received_at, 'YYYY-MM-DD') end
      ),
      'opsDepartments', a.ops_departments,
      'linkedRenewalLeadId', coalesce(a.linked_renewal_lead_id, a.renewed_lead_id),
      'linkedRenewalContractNumber', a.linked_renewal_contract_number,
      'linkedRenewalSubmitted', a.linked_renewal_submitted,
      'linkedRenewalFinanceConfirmed', a.linked_renewal_finance_confirmed,
      'signedOn', a.signed_on,
      'submittedAt', a.submitted_at,
      'canEdit', a.can_edit
    )
    order by
      case when a.expected_renewal_date is null then 1 else 0 end,
      a.expected_renewal_date asc nulls last,
      a.submitted_at desc nulls last
  ), '[]'::jsonb) into v_rows
  from assembled a;

  return jsonb_build_object(
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'rows', v_rows,
    'canManageContracts', iwish.has_permission(auth.uid(), 'contracts.manage')
  );
end;
$$;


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
      and jsonb_array_length(form.attachments) = 0 then 'none' end,
    'renewalStatus', case when renewal.lead_id is not null then 'lost' end,
    'lostReason', nullif(btrim(renewal.lost_reason), ''),
    'lostOn', case when renewal.lost_on is not null then to_char(renewal.lost_on, 'YYYY-MM-DD') end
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
  left join public.crm_renewal_records renewal
    on renewal.lead_id = a.lead_id
   and renewal.renewal_status = 'lost'
   and renewal.lost_on is not null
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

