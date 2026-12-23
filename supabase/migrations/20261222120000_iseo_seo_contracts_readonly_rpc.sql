-- 只读 SEO 合同同步接口（供 iSEO 数据系统单向拉取 SEO 客户合同资料）
-- 特性：
-- 1. 仅新增只读 SQL RPC（public.rpc_iseo_seo_contracts），不修改现有业务表、不触碰既有送运营队列；
-- 2. 严格 revoke public/anon/authenticated，仅授权 service_role，由独立 API 路由 Bearer Token 鉴权后调用；
-- 3. 覆盖成交线索合同（首签 / 续约 / 追加）与已发布历史合同提交记录；
-- 4. 对齐续费中心口径：支持 serviceEndsOn -> 旧 contracts.end_date -> crm_renewal_records.expected_renewal_date 三级到期日回退，
--    以及新 crm_allocation.handoffs -> 旧 lead_project_assignments 双轨部门识别与续约自动闭环状态；
-- 5. bonusTerms 仅输出纯文本并剥离残余 HTML 标签（不返回 bonusTermsHtml），attachments 仅输出安全元数据。

create or replace function public.rpc_iseo_seo_contracts(
  p_updated_since timestamptz default null,
  p_include_history boolean default true,
  p_include_sem boolean default false,
  p_limit integer default 100,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_include_history boolean := coalesce(p_include_history, true);
  v_include_sem boolean := coalesce(p_include_sem, false);
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_total integer := 0;
  v_items jsonb := '[]'::jsonb;
begin
  with linked_renewals as (
    select distinct on (child.renewed_from_lead_id)
      child.renewed_from_lead_id as source_lead_id,
      (
        crm_allocation.operations_date(cs.finance->>'receivedOn') is not null
        and nullif(btrim(cs.finance->>'receivedAmount'), '') is not null
      ) as child_finance_confirmed,
      greatest(child.updated_at, cs.updated_at, cs.finance_confirmed_at) as child_updated_at
    from public.leads child
    join public.deal_contract_submissions cs on cs.lead_id = child.id
    where child.contract_kind = 'renewal'
      and child.renewed_from_lead_id is not null
      and not coalesce(child.is_deleted, false)
    order by child.renewed_from_lead_id, child.created_at desc
  ),
  lead_candidates as (
    select
      'lead'::text as source,
      l.id as deal_id,
      l.parent_lead_id as parent_deal_id,
      l.renewed_from_lead_id as renewed_from_deal_id,
      case
        when l.contract_kind = 'renewal' then 'renewal'
        when l.parent_lead_id is not null then 'addon'
        else 'initial'
      end as contract_kind,
      s.submitted as data,
      case when jsonb_typeof(s.finance) = 'object' then s.finance else '{}'::jsonb end as finance,
      case when jsonb_typeof(s.submitted_attachments) = 'array' then s.submitted_attachments else '[]'::jsonb end as raw_attachments,
      crm_allocation.customer_display_names(l.name, s.submitted) as customer_names,
      coalesce(nullif(btrim(s.submitted->>'website'), ''), nullif(btrim(l.website), '')) as website,
      coalesce(nullif(btrim(s.submitted->>'salesperson'), ''), nullif(btrim(p.full_name), '')) as salesperson,
      coalesce(nullif(btrim(s.finance->>'contractNumber'), ''), nullif(btrim(s.submitted->>'contractNumber'), '')) as contract_number,
      coalesce(
        crm_allocation.operations_date(s.finance->>'signedOn'),
        crm_allocation.operations_date(s.submitted->>'signedOn')
      ) as signed_on,
      crm_allocation.operations_date(s.submitted->>'serviceStartsOn') as service_starts_on,
      crm_allocation.operations_date(s.submitted->>'serviceEndsOn') as contract_end_date_text,
      legacy_c.end_date as legacy_contract_end_date,
      r.expected_renewal_date as override_expected_renewal_date,
      case
        when coalesce(lr.child_finance_confirmed, false) then 'renewed'
        else r.renewal_status
      end as renewal_status,
      r.sales_note,
      r.contract_followup,
      r.lost_reason,
      (s.finance_confirmed_at is not null) as finance_confirmed_flag,
      coalesce(handoff_info.departments, lpa_info.departments, '[]'::jsonb) as departments,
      coalesce(handoff_info.has_handoffs, false) as has_handoffs,
      (lpa.id is not null) as has_legacy_assignment,
      coalesce(handoff_info.has_seo_service_handoff, false) as has_seo_service_handoff,
      coalesce(handoff_info.has_sem_service_handoff, false) as has_sem_service_handoff,
      coalesce(handoff_info.has_seo_dept_handoff, false) as has_seo_dept_handoff,
      (
        not coalesce(handoff_info.has_handoffs, false)
        and replace(coalesce(lpa_dept.name, ''), ' ', '') = 'SEO营销部'
      ) as has_legacy_seo_dept,
      greatest(
        l.updated_at,
        s.updated_at,
        s.submitted_at,
        s.finance_confirmed_at,
        a.confirmed_at,
        a.submitted_at,
        lpa.updated_at,
        r.updated_at,
        legacy_c.updated_at,
        lr.child_updated_at
      ) as crm_updated_at
    from public.leads l
    join public.deal_contract_submissions s on s.lead_id = l.id and s.submitted is not null
    left join public.profiles p on p.id = l.owner_id
    left join public.crm_renewal_records r on r.lead_id = l.id
    left join crm_allocation.assignments a on a.lead_id = l.id
    left join public.lead_project_assignments lpa on lpa.lead_id = l.id
    left join public.ops_departments lpa_dept on lpa_dept.id = lpa.department_id
    left join linked_renewals lr on lr.source_lead_id = l.id
    left join lateral (
      select c.end_date, c.updated_at
      from public.contracts c
      where c.lead_id = l.id and c.end_date is not null
      order by c.end_date desc, c.created_at desc
      limit 1
    ) legacy_c on true
    left join lateral (
      select
        (count(*) > 0) as has_handoffs,
        bool_or('seo/seo' = any(h.service_ids)) as has_seo_service_handoff,
        bool_or('seo/sem' = any(h.service_ids)) as has_sem_service_handoff,
        bool_or(replace(od.name, ' ', '') = 'SEO营销部') as has_seo_dept_handoff,
        (
          select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name, x.id)
          from (
            select distinct od2.id, od2.name
            from crm_allocation.handoffs h2
            join public.ops_departments od2 on od2.id = h2.department_id
            where a.id is not null and h2.assignment_id = a.id and h2.active
          ) x
        ) as departments
      from crm_allocation.handoffs h
      join public.ops_departments od on od.id = h.department_id
      where a.id is not null and h.assignment_id = a.id and h.active
    ) handoff_info on true
    left join lateral (
      select
        case
          when lpa_dept.id is not null then jsonb_build_array(jsonb_build_object('id', lpa_dept.id, 'name', lpa_dept.name))
          else null
        end as departments
    ) lpa_info on true
    where l.status = 'closed'
      and l.close_result in ('won', '成交')
      and not coalesce(l.is_deleted, false)
  ),
  history_candidates as (
    select
      'history'::text as source,
      hr.id as deal_id,
      null::uuid as parent_deal_id,
      null::uuid as renewed_from_deal_id,
      'initial'::text as contract_kind,
      hs.data as data,
      case when jsonb_typeof(hs.finance) = 'object' then hs.finance else '{}'::jsonb end as finance,
      case when jsonb_typeof(hs.attachments) = 'array' then hs.attachments else '[]'::jsonb end as raw_attachments,
      crm_allocation.customer_display_names(hr.raw_values->>7, hs.data) as customer_names,
      nullif(btrim(hs.data->>'website'), '') as website,
      coalesce(nullif(btrim(hs.data->>'salesperson'), ''), nullif(btrim(hp.full_name), '')) as salesperson,
      coalesce(
        nullif(btrim(hs.finance->>'contractNumber'), ''),
        nullif(btrim(hs.data->>'contractNumber'), ''),
        nullif(btrim(hr.generated_contract_number), ''),
        nullif(btrim(hr.raw_values->>8), ''),
        nullif(btrim(hr.fields->>'I'), '')
      ) as contract_number,
      coalesce(
        crm_allocation.operations_date(hs.finance->>'signedOn'),
        crm_allocation.operations_date(hs.data->>'signedOn')
      ) as signed_on,
      crm_allocation.operations_date(hs.data->>'serviceStartsOn') as service_starts_on,
      crm_allocation.operations_date(hs.data->>'serviceEndsOn') as contract_end_date_text,
      null::date as legacy_contract_end_date,
      null::date as override_expected_renewal_date,
      null::text as renewal_status,
      null::text as sales_note,
      null::text as contract_followup,
      null::text as lost_reason,
      false as finance_confirmed_flag,
      coalesce(handoff_info.departments, '[]'::jsonb) as departments,
      coalesce(handoff_info.has_handoffs, false) as has_handoffs,
      false as has_legacy_assignment,
      coalesce(handoff_info.has_seo_service_handoff, false) as has_seo_service_handoff,
      coalesce(handoff_info.has_sem_service_handoff, false) as has_sem_service_handoff,
      coalesce(handoff_info.has_seo_dept_handoff, false) as has_seo_dept_handoff,
      false as has_legacy_seo_dept,
      greatest(
        hs.submitted_at,
        hr.updated_at,
        ha.confirmed_at,
        ha.submitted_at
      ) as crm_updated_at
    from crm_allocation.history_submissions hs
    join public.deal_history_records hr on hr.id = hs.history_id
    join public.deal_history_batches hb on hb.id = hr.batch_id and hb.published_at is not null
    left join public.profiles hp on hp.id = hr.owner_id
    left join crm_allocation.assignments ha on ha.history_id = hr.id
    left join lateral (
      select
        (count(*) > 0) as has_handoffs,
        bool_or('seo/seo' = any(h.service_ids)) as has_seo_service_handoff,
        bool_or('seo/sem' = any(h.service_ids)) as has_sem_service_handoff,
        bool_or(replace(od.name, ' ', '') = 'SEO营销部') as has_seo_dept_handoff,
        (
          select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.name, x.id)
          from (
            select distinct od2.id, od2.name
            from crm_allocation.handoffs h2
            join public.ops_departments od2 on od2.id = h2.department_id
            where ha.id is not null and h2.assignment_id = ha.id and h2.active
          ) x
        ) as departments
      from crm_allocation.handoffs h
      join public.ops_departments od on od.id = h.department_id
      where ha.id is not null and h.assignment_id = ha.id and h.active
    ) handoff_info on true
    where v_include_history
  ),
  all_candidates as (
    select * from lead_candidates
    union all
    select * from history_candidates
  ),
  seo_matched as (
    select
      c.*,
      case when jsonb_typeof(c.data->'services') = 'object' then c.data->'services' else '{}'::jsonb end as services
    from all_candidates c
    where
      -- 1) Explicit services.seo contains 'seo' (or 'sem' when p_include_sem = true)
      coalesce(
        jsonb_typeof(c.data->'services') = 'object'
        and jsonb_typeof(c.data->'services'->'seo') = 'array'
        and (
          (c.data->'services'->'seo') ? 'seo'
          or (v_include_sem and (c.data->'services'->'seo') ? 'sem')
        ),
        false
      )
      -- 2) Active handoff explicitly carries 'seo/seo' (or 'seo/sem' when p_include_sem = true)
      or c.has_seo_service_handoff
      or (v_include_sem and c.has_sem_service_handoff)
      -- 3) Department fallback (SEO营销部 via active handoff or legacy lead_project_assignments),
      --    unless contract explicitly tagged pure SEM while p_include_sem = false.
      or (
        (c.has_seo_dept_handoff or c.has_legacy_seo_dept)
        and not coalesce(
          not v_include_sem
          and jsonb_typeof(c.data->'services') = 'object'
          and jsonb_typeof(c.data->'services'->'seo') = 'array'
          and (c.data->'services'->'seo') ? 'sem'
          and not ((c.data->'services'->'seo') ? 'seo'),
          false
        )
      )
  ),
  filtered as (
    select
      m.*,
      (
        exists (
          select 1
          from jsonb_each(m.services) kv(k, v)
          where kv.k <> 'seo'
            and (
              kv.v = 'true'::jsonb
              or (jsonb_typeof(kv.v) = 'array' and (jsonb_array_length(kv.v) > 0 or kv.k in ('website', 'creative')))
            )
        )
        or (
          coalesce(jsonb_typeof(m.services->'seo') = 'array', false)
          and exists (
            select 1
            from jsonb_array_elements_text(m.services->'seo') elem(val)
            where lower(elem.val) <> 'seo'
          )
        )
      ) as is_bundled,
      crm_allocation.operations_date(m.finance->>'receivedOn') as fin_received_on,
      nullif(btrim(m.finance->>'receivedAmount'), '') as fin_received_amount,
      nullif(btrim(m.finance->>'legalName'), '') as fin_legal_name,
      nullif(btrim(m.finance->>'currency'), '') as fin_currency,
      coalesce(
        m.contract_end_date_text,
        case when m.legacy_contract_end_date is not null then to_char(m.legacy_contract_end_date, 'YYYY-MM-DD') end,
        case when m.override_expected_renewal_date is not null then to_char(m.override_expected_renewal_date, 'YYYY-MM-DD') end
      ) as effective_service_ends_on,
      case
        when m.contract_end_date_text is not null then 'contract'
        when m.legacy_contract_end_date is not null then 'legacy_contract'
        when m.override_expected_renewal_date is not null then 'renewal_override'
        else null
      end as end_date_source,
      coalesce(
        m.override_expected_renewal_date,
        case when m.contract_end_date_text is not null then m.contract_end_date_text::date end,
        m.legacy_contract_end_date
      ) as effective_expected_renewal_date
    from seo_matched m
    where p_updated_since is null or m.crm_updated_at >= p_updated_since
  ),
  counted as (
    select count(*)::integer as total from filtered
  ),
  paged as (
    select
      f.*,
      coalesce(
        (
          select jsonb_agg(att.entry order by att.ord)
          from (
            select
              elem.ord,
              jsonb_strip_nulls(jsonb_build_object(
                'name', nullif(btrim(elem.val->>'name'), ''),
                'path', nullif(btrim(elem.val->>'path'), '')
              )) as entry
            from jsonb_array_elements(f.raw_attachments) with ordinality as elem(val, ord)
            where jsonb_typeof(elem.val) = 'object'
              and nullif(btrim(elem.val->>'name'), '') is not null
            order by elem.ord
            limit 50
          ) att
        ),
        '[]'::jsonb
      ) as safe_attachments
    from filtered f
    order by f.crm_updated_at desc, f.source asc, f.deal_id asc
    limit v_limit
    offset v_offset
  )
  select
    (select total from counted),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'source', p.source,
            'dealId', p.deal_id,
            'parentDealId', p.parent_deal_id,
            'renewedFromDealId', p.renewed_from_deal_id,
            'contractKind', p.contract_kind,
            'recordStatus', 'active',
            'contractNumber', p.contract_number,
            'companyName', p.customer_names->>'company',
            'mainlandCompanyName', p.customer_names->>'mainlandCompanyName',
            'hongKongCompanyName', p.customer_names->>'hongKongCompanyName',
            'shortName', nullif(btrim(p.data->>'shortName'), ''),
            'website', p.website,
            'contactName', nullif(btrim(p.data->>'contactName'), ''),
            'contactTitle', nullif(btrim(p.data->>'contactTitle'), ''),
            'phone', nullif(btrim(p.data->>'phone'), ''),
            'email', nullif(btrim(p.data->>'email'), ''),
            'salesperson', p.salesperson,
            'services', p.services,
            'isBundled', p.is_bundled,
            'allocationStatus', case
              when p.finance_confirmed_flag or (p.fin_received_on is not null and p.fin_received_amount is not null) then 'finance_confirmed'
              when p.has_handoffs or p.has_legacy_assignment then 'allocated'
              else 'submitted'
            end,
            'signedOn', p.signed_on,
            'serviceStartsOn', p.service_starts_on,
            'serviceEndsOn', p.effective_service_ends_on,
            'endDateSource', p.end_date_source,
            'currency', coalesce(p.fin_currency, nullif(btrim(p.data->>'currency'), ''), 'CNY'),
            'baseFee', coalesce(nullif(btrim(p.finance->>'baseFee'), ''), nullif(btrim(p.data->>'baseFee'), '')),
            'serviceFees', nullif(btrim(p.data->>'serviceFees'), ''),
            'cooperation', nullif(btrim(p.data->>'cooperation'), ''),
            'spendRatio', nullif(btrim(p.data->>'spendRatio'), ''),
            'bonusAmount', nullif(btrim(p.data->>'bonusAmount'), ''),
            'bonusTerms', nullif(btrim(regexp_replace(coalesce(p.data->>'bonusTerms', ''), '<[^>]+>', '', 'g'), E' \r\n'), ''),
            'needs', nullif(btrim(p.data->>'needs'), ''),
            'finance', jsonb_strip_nulls(jsonb_build_object(
              'legalName', p.fin_legal_name,
              'receivedOn', p.fin_received_on,
              'receivedAmount', p.fin_received_amount,
              'currency', case
                when p.fin_currency is not null then p.fin_currency
                when p.fin_received_on is not null or p.fin_received_amount is not null then nullif(btrim(p.data->>'currency'), '')
                else null
              end
            )),
            'renewal', jsonb_strip_nulls(jsonb_build_object(
              'expectedRenewalDate', case when p.effective_expected_renewal_date is not null then to_char(p.effective_expected_renewal_date, 'YYYY-MM-DD') end,
              'renewalStatus', p.renewal_status,
              'salesNote', nullif(btrim(p.sales_note), ''),
              'contractFollowup', nullif(btrim(p.contract_followup), ''),
              'lostReason', nullif(btrim(p.lost_reason), '')
            )),
            'attachments', p.safe_attachments,
            'departments', p.departments,
            'crmUpdatedAt', p.crm_updated_at
          )
          order by p.crm_updated_at desc, p.source asc, p.deal_id asc
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_total, v_items;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'hasMore', (v_offset + jsonb_array_length(v_items)) < v_total,
    'emptyConfirmed', (p_updated_since is null and v_total = 0)
  );
end;
$$;

revoke all on function public.rpc_iseo_seo_contracts(timestamptz, boolean, boolean, integer, integer)
  from public, anon, authenticated;
grant execute on function public.rpc_iseo_seo_contracts(timestamptz, boolean, boolean, integer, integer)
  to service_role;
