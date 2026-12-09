-- 续费中心到期日回退：当 crm_renewal_records.expected_renewal_date 与合同 serviceEndsOn 均为空时，
-- 自动回退读取旧 public.contracts 表中已录入的 end_date，让存量已有合同到期日的客户立即显示月份与倒计时。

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

create or replace function public.rpc_renewal_reminder_due_targets(p_today date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := coalesce(p_today, (timezone('Asia/Shanghai', now()))::date);
  v_targets jsonb;
begin
  with candidates as (
    select
      l.id as lead_id,
      l.owner_id as recipient_id,
      p.full_name as recipient_name,
      p.feishu_open_id as profile_open_id,
      u.email as recipient_email,
      crm_allocation.customer_display_names(l.name, s.submitted)->>'company' as company_name,
      coalesce(nullif(btrim(s.finance->>'contractNumber'), ''), nullif(btrim(s.submitted->>'contractNumber'), '')) as contract_number,
      nullif(btrim(s.submitted->>'cooperation'), '') as cooperation_mode,
      nullif(btrim(s.submitted->>'baseFee'), '') as last_amount,
      coalesce(nullif(btrim(s.finance->>'currency'), ''), nullif(btrim(s.submitted->>'currency'), '')) as renewal_currency,
      coalesce(
        r.expected_renewal_date,
        case when crm_allocation.operations_date(s.submitted->>'serviceEndsOn') is not null
             then crm_allocation.operations_date(s.submitted->>'serviceEndsOn')::date end,
        (
          select c.end_date
          from public.contracts c
          where c.lead_id = l.id and c.end_date is not null
          order by c.end_date desc, c.created_at desc
          limit 1
        )
      ) as target_end_date,
      coalesce(r.renewal_status, 'pending') as renewal_status
    from public.leads l
    join public.deal_contract_submissions s on s.lead_id = l.id and s.submitted is not null
    join public.profiles p on p.id = l.owner_id and coalesce(p.status, 'active') = 'active'
    left join auth.users u on u.id = l.owner_id
    left join public.crm_renewal_records r on r.lead_id = l.id
    where l.status = 'closed'
      and l.close_result in ('won', '成交')
      and not coalesce(l.is_deleted, false)
      and l.owner_id is not null
      and coalesce(r.renewal_status, 'pending') not in ('renewed', 'lost')
      and not exists (
        select 1
        from public.leads child
        join public.deal_contract_submissions cs on cs.lead_id = child.id
        where child.contract_kind = 'renewal'
          and child.renewed_from_lead_id = l.id
          and not coalesce(child.is_deleted, false)
          and crm_allocation.operations_date(cs.finance->>'receivedOn') is not null
          and nullif(btrim(cs.finance->>'receivedAmount'), '') is not null
      )
  ),
  matched as (
    select
      c.*,
      (c.target_end_date - v_today) as milestone_days
    from candidates c
    where c.target_end_date is not null
      and (c.target_end_date - v_today) in (45, 30, 20, 15, 7, 6, 5, 4, 3, 2, 1)
  ),
  resolved as (
    select
      m.*,
      log.id as existing_log_id,
      log.in_app_notification_id,
      log.feishu_status as existing_feishu_status,
      coalesce(
        nullif(btrim(m.profile_open_id), ''),
        (select om.feishu_user_id from public.ops_members om where om.is_active and om.auth_user_id = m.recipient_id limit 1),
        (select om.feishu_user_id from public.ops_members om where om.is_active and m.recipient_email is not null and lower(om.email) = lower(m.recipient_email) limit 1),
        (
          select case when count(*) = 1 then min(om.feishu_user_id) end
          from public.ops_members om
          where om.is_active and m.recipient_name is not null and btrim(om.full_name) = btrim(m.recipient_name)
        )
      ) as feishu_open_id,
      coalesce(
        (
          select array_agg(distinct od.name order by od.name)
          from crm_allocation.assignments a
          join crm_allocation.handoffs h on h.assignment_id = a.id and h.active
          join public.ops_departments od on od.id = h.department_id
          where a.lead_id = m.lead_id
        ),
        (
          select array_agg(distinct od.name order by od.name)
          from public.lead_project_assignments lpa
          join public.ops_departments od on od.id = lpa.department_id
          where lpa.lead_id = m.lead_id
        ),
        array[]::text[]
      ) as ops_department_names
    from matched m
    left join public.crm_renewal_reminder_logs log
      on log.lead_id = m.lead_id
     and log.target_end_date = m.target_end_date
     and log.milestone_days = m.milestone_days
    where log.id is null
       or log.in_app_notification_id is null
       or log.feishu_status in ('pending', 'failed')
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'leadId', r.lead_id,
      'recipientId', r.recipient_id,
      'recipientName', r.recipient_name,
      'feishuOpenId', r.feishu_open_id,
      'companyName', r.company_name,
      'contractNumber', r.contract_number,
      'cooperationMode', r.cooperation_mode,
      'lastAmount', r.last_amount,
      'renewalCurrency', r.renewal_currency,
      'targetEndDate', to_char(r.target_end_date, 'YYYY-MM-DD'),
      'milestoneDays', r.milestone_days,
      'renewalStatus', r.renewal_status,
      'opsDepartmentNames', to_jsonb(r.ops_department_names),
      'existingLogId', r.existing_log_id,
      'inAppNotificationId', r.in_app_notification_id,
      'existingFeishuStatus', r.existing_feishu_status
    )
    order by r.milestone_days asc, r.lead_id
  ), '[]'::jsonb) into v_targets
  from resolved r;

  return jsonb_build_object('today', to_char(v_today, 'YYYY-MM-DD'), 'targets', v_targets);
end;
$$;
