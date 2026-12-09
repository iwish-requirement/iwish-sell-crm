-- 续费中心全面升级（Phase 2 数据底座）：
-- 1. 合同资料补「合同服务结束日期」serviceEndsOn（选填，不早于开始日期）；
-- 2. 支持已成交客户创建「续约合同」rpc_deal_renewal_create（挂在首签线索下，contract_kind='renewal'，记录 renewed_from_lead_id）；
--    注：保持原有 operations_deliveries 的 source='lead' 兼容运营系统，不破坏运营侧收单协议；
-- 3. 新建 public.crm_renewal_records 承接 21 个非黄色业务字段中的可维护项与结构化续费判断状态；
-- 4. 财务确认续约合同到账时通过触发器自动闭环上一期续费单（标记已续费、回填到账金额/币种/时间、停发后续倒计时提醒）；
-- 5. 提供 rpc_renewal_center_list() 与 rpc_renewal_record_upsert()，带出 21 个非黄色字段与运营承接部门。

alter table public.leads add column if not exists contract_kind text;
alter table public.leads add column if not exists renewed_from_lead_id uuid references public.leads(id) on delete set null;
alter table public.leads drop constraint if exists leads_contract_kind_check;
alter table public.leads add constraint leads_contract_kind_check
  check (contract_kind is null or (contract_kind = 'renewal' and parent_lead_id is not null));
create index if not exists idx_leads_renewed_from on public.leads(renewed_from_lead_id) where renewed_from_lead_id is not null;

-- 1) 更新合同资料提交保存 RPC：增加选填字段 serviceEndsOn 并校验不早于 serviceStartsOn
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
  v_end_date text;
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

  p_data := jsonb_strip_nulls(jsonb_build_object(
    'mainlandCompanyName', v_row.draft->'mainlandCompanyName',
    'hongKongCompanyName', v_row.draft->'hongKongCompanyName'
  )) || p_data;
  if nullif(btrim(p_data->>'mainlandCompanyName'), '') is not null then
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

  if p_data ? 'attachmentStatus' and p_data->>'attachmentStatus' not in ('', 'none') then
    raise exception 'ERR_VALIDATION:deal_contract_attachment_status';
  end if;
  if jsonb_array_length(p_attachments) = 0
     and coalesce(p_data->>'attachmentStatus', v_row.draft->>'attachmentStatus') = 'none' then
    p_data := p_data || '{"attachmentStatus":"none"}'::jsonb;
  else
    p_data := p_data - 'attachmentStatus';
  end if;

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
    v_end_date := nullif(btrim(coalesce(v_effective->>'serviceEndsOn', '')), '');
    if v_end_date is not null then
      if v_end_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'ERR_VALIDATION:deal_contract_date';
      end if;
      if v_end_date::date < (v_effective->>'serviceStartsOn')::date then
        raise exception 'ERR_VALIDATION:deal_contract_service_end_before_start';
      end if;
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

-- 2) 成交客户建「续约合同」RPC（挂在首签线索下，预填上一期资料与服务开始日=上期结束日+1）
create or replace function public.rpc_deal_renewal_create(p_parent_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_parent public.leads;
  v_root public.leads;
  v_seq integer;
  v_id uuid;
  v_prev_data jsonb;
  v_prev_end text;
  v_next_start text;
  v_prefill jsonb;
begin
  if not iwish.can_access_deal_contract_submission(p_parent_id, true) then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:deal_renewal';
  end if;
  select * into v_parent from public.leads where id = p_parent_id;
  select * into v_root from public.leads where id = coalesce(v_parent.parent_lead_id, v_parent.id) for update;
  if v_root.id is null or coalesce(v_root.is_deleted, false) or v_root.status <> 'closed' or v_root.close_result not in ('won', '成交') then
    raise exception 'ERR_VALIDATION:deal_renewal_parent';
  end if;

  select count(*) + 1 into v_seq
  from public.leads
  where parent_lead_id = v_root.id and contract_kind = 'renewal';

  insert into public.leads (
    team_id, owner_id, created_by, name, source, stage, status, close_result, close_reason,
    customer_name, customer_phone, customer_email, address, wechat, customer_grade,
    source_level1, source_level2, responsibility_type, website, product_category,
    customer_attribute, follow_up_stage, allocation_status, parent_lead_id, contract_kind, renewed_from_lead_id
  ) values (
    v_root.team_id, v_root.owner_id, auth.uid(), v_root.name || ' · 续约 ' || v_seq, v_root.source, 'Won', 'closed', 'won',
    '续约合同（首签：' || v_root.name || '）',
    v_root.customer_name, v_root.customer_phone, v_root.customer_email, v_root.address, v_root.wechat, v_root.customer_grade,
    v_root.source_level1, v_root.source_level2, v_root.responsibility_type, v_root.website, v_root.product_category,
    v_root.customer_attribute, 'won', 'pending', v_root.id, 'renewal', v_parent.id
  ) returning id into v_id;

  select coalesce(s.submitted, s.draft) into v_prev_data
  from public.deal_contract_submissions s
  where s.lead_id = v_parent.id;

  if v_prev_data is null and v_parent.id <> v_root.id then
    select coalesce(s.submitted, s.draft) into v_prev_data
    from public.deal_contract_submissions s
    where s.lead_id = v_root.id;
  end if;

  v_prev_end := crm_allocation.operations_date(v_prev_data->>'serviceEndsOn');
  if v_prev_end is not null then
    v_next_start := to_char((v_prev_end::date + 1), 'YYYY-MM-DD');
  end if;

  v_prefill := jsonb_strip_nulls(jsonb_build_object(
    'mainlandCompanyName', v_prev_data->'mainlandCompanyName',
    'hongKongCompanyName', v_prev_data->'hongKongCompanyName',
    'companyName', v_prev_data->'companyName',
    'shortName', v_prev_data->'shortName',
    'salesperson', v_prev_data->'salesperson',
    'website', v_prev_data->'website',
    'category', v_prev_data->'category',
    'contactName', v_prev_data->'contactName',
    'contactTitle', v_prev_data->'contactTitle',
    'phone', v_prev_data->'phone',
    'email', v_prev_data->'email',
    'address', v_prev_data->'address',
    'currency', v_prev_data->'currency',
    'cooperation', v_prev_data->'cooperation',
    'services', v_prev_data->'services',
    'serviceStartsOn', case when v_next_start is not null then to_jsonb(v_next_start) end
  ));

  insert into public.deal_contract_submissions (lead_id, draft)
  values (v_id, coalesce(v_prefill, '{}'::jsonb));

  perform iwish.audit(
    auth.uid(), 'deal_renewal_create', 'lead', v_id::text,
    jsonb_build_object('parent_lead_id', v_root.id, 'renewed_from_lead_id', v_parent.id),
    jsonb_build_object('name', v_root.name || ' · 续约 ' || v_seq),
    null
  );
  return v_id;
end;
$$;
revoke all on function public.rpc_deal_renewal_create(uuid) from public, anon;
grant execute on function public.rpc_deal_renewal_create(uuid) to authenticated;

-- 3) 续费跟进扩展表（承接 21 个非黄色业务字段的可维护列与结构化续费判断状态）
create table if not exists public.crm_renewal_records (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  expected_renewal_date date,
  account_currency text check (account_currency is null or account_currency in ('CNY', 'USD')),
  non_quarterly_spend_usd numeric(14,2),
  ad_account_settlement_method text,
  renewal_status text not null default 'pending'
    check (renewal_status in ('pending', 'following', 'at_risk', 'renewed', 'lost', 'legacy')),
  judgment_source text not null default 'manual'
    check (judgment_source in ('manual', 'auto_contract')),
  sales_note text,
  contract_followup text,
  lost_reason text,
  renewed_lead_id uuid references public.leads(id) on delete set null,
  received_amount numeric(14,2),
  received_currency text check (received_currency is null or received_currency in ('CNY', 'USD')),
  received_at date,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_crm_renewal_records_status on public.crm_renewal_records(renewal_status);
create index if not exists idx_crm_renewal_records_expected_date on public.crm_renewal_records(expected_renewal_date) where expected_renewal_date is not null;

alter table public.crm_renewal_records enable row level security;

drop policy if exists crm_renewal_records_select on public.crm_renewal_records;
create policy crm_renewal_records_select on public.crm_renewal_records
  for select to authenticated
  using (iwish.can_access_deal_contract_submission(lead_id, false));

-- 4) 双轨自动闭环触发器：续约单经财务确认到账后，自动将上一期续费记录判为已续费（已到账）并回填到账信息
create or replace function iwish.sync_renewal_closure_from_finance()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_lead public.leads;
  v_received_on text;
  v_received_amount text;
  v_currency text;
begin
  select * into v_lead from public.leads where id = new.lead_id;
  if v_lead.id is null or v_lead.contract_kind is distinct from 'renewal' or v_lead.renewed_from_lead_id is null then
    return new;
  end if;

  v_received_on := crm_allocation.operations_date(new.finance->>'receivedOn');
  v_received_amount := nullif(btrim(coalesce(new.finance->>'receivedAmount', '')), '');
  v_currency := coalesce(
    nullif(btrim(new.finance->>'currency'), ''),
    nullif(btrim(new.submitted->>'currency'), ''),
    nullif(btrim(new.draft->>'currency'), '')
  );

  if v_received_on is not null
     and v_received_amount is not null
     and v_received_amount ~ '^(?=.*[1-9])[0-9]{1,14}(\.[0-9]{1,2})?$' then
    insert into public.crm_renewal_records (
      lead_id, renewal_status, judgment_source, renewed_lead_id,
      received_amount, received_currency, received_at, updated_at
    ) values (
      v_lead.renewed_from_lead_id,
      'renewed',
      'auto_contract',
      new.lead_id,
      v_received_amount::numeric(14,2),
      case when v_currency in ('CNY', 'USD') then v_currency else null end,
      v_received_on::date,
      now()
    )
    on conflict (lead_id) do update set
      renewal_status = 'renewed',
      judgment_source = 'auto_contract',
      renewed_lead_id = excluded.renewed_lead_id,
      received_amount = excluded.received_amount,
      received_currency = coalesce(excluded.received_currency, public.crm_renewal_records.received_currency),
      received_at = excluded.received_at,
      updated_at = now();
  end if;

  return new;
end;
$$;

drop trigger if exists trg_sync_renewal_closure_from_finance on public.deal_contract_submissions;
create trigger trg_sync_renewal_closure_from_finance
after insert or update of finance, submitted_at on public.deal_contract_submissions
for each row execute function iwish.sync_renewal_closure_from_finance();

-- 5) 续费中心列表 RPC：聚合新版成交合同 + 21 非黄色字段 + 运营承接部门 + 双轨续约单状态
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
      coalesce(d.override_expected_renewal_date, case when d.service_ends_on is not null then d.service_ends_on::date end) as expected_renewal_date,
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
      'serviceEndsOn', a.service_ends_on,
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
revoke all on function public.rpc_renewal_center_list() from public, anon;
grant execute on function public.rpc_renewal_center_list() to authenticated;

-- 6) 续费跟进记录更新 RPC（21 字段中可维护项 + 续费状态 + 管理员手动核销兜底）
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
    sales_note, contract_followup, lost_reason,
    received_amount, received_currency, received_at,
    updated_by, updated_at
  ) values (
    p_lead_id, v_expected_date, v_account_currency, v_spend,
    v_settlement, v_status, v_judgment_source,
    v_sales_note, v_contract_followup, v_lost_reason,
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
    received_amount = excluded.received_amount,
    received_currency = excluded.received_currency,
    received_at = excluded.received_at,
    updated_by = auth.uid(),
    updated_at = now()
  returning * into v_result;

  perform iwish.audit(
    auth.uid(), 'update_renewal_record', 'lead', p_lead_id::text,
    to_jsonb(v_existing), to_jsonb(v_result), null
  );
  return v_result;
end;
$$;
revoke all on function public.rpc_renewal_record_upsert(uuid, jsonb) from public, anon;
grant execute on function public.rpc_renewal_record_upsert(uuid, jsonb) to authenticated;
