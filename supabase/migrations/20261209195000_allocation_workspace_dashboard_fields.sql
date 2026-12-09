-- 分配中心升级：在 workspace 列表行中补返回合同签订日期、合同编号、合同金额与财务确认到账金额，
-- 支撑分配中心顶部仪表盘（状态/金额/部门分布/按月趋势）、合同月份筛选、承接部门筛选与多字段排序。

create or replace function crm_allocation.workspace(p_pending boolean)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_cutover timestamptz := crm_allocation.required_after();
  v_rows jsonb;
begin
  if v_cutover is null or p_pending is null
    or (not p_pending and not iwish.has_permission(auth.uid(), 'allocations.read')) then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:department_allocation';
  end if;
  with leads as (
    select
      'lead' as source,
      l.id,
      crm_allocation.customer_display_names(l.name, s.submitted) as customer,
      coalesce(nullif(s.submitted->>'salesperson',''), p.full_name) as salesperson,
      s.submitted_at,
      s.submitted->'services' as services,
      previous.name as legacy_department,
      coalesce(crm_allocation.operations_date(s.submitted->>'signedOn'), nullif(btrim(s.submitted->>'signedOn'), '')) as signed_on,
      coalesce(nullif(btrim(s.finance->>'contractNumber'), ''), nullif(btrim(s.submitted->>'contractNumber'), '')) as contract_number,
      nullif(btrim(s.submitted->>'baseFee'), '') as base_fee,
      coalesce(nullif(btrim(s.finance->>'currency'), ''), nullif(btrim(s.submitted->>'currency'), '')) as currency,
      nullif(btrim(s.finance->>'receivedAmount'), '') as received_amount,
      nullif(btrim(s.finance->>'currency'), '') as received_currency,
      coalesce(crm_allocation.operations_date(s.finance->>'receivedOn'), nullif(btrim(s.finance->>'receivedOn'), '')) as received_on,
      l.updated_at as sort_at
    from public.leads l
    left join public.profiles p on p.id = l.owner_id
    left join public.deal_contract_submissions s on s.lead_id = l.id
    left join public.lead_project_assignments a on a.lead_id = l.id
    left join public.ops_departments previous on previous.id = a.department_id
    where l.status = 'closed' and l.close_result in ('won','成交') and not coalesce(l.is_deleted, false)
      and crm_allocation.can_view('lead', l.id)
      and case when p_pending then s.submitted_at is null or s.submitted_at < v_cutover
               else s.submitted_at >= v_cutover end
  ), historical as (
    select
      'history' as source,
      r.id,
      crm_allocation.customer_display_names(r.raw_values->>7, s.data) as customer,
      s.data->>'salesperson' as salesperson,
      s.submitted_at,
      s.data->'services' as services,
      nullif(r.raw_values->>30,'') as legacy_department,
      coalesce(crm_allocation.operations_date(s.data->>'signedOn'), nullif(btrim(s.data->>'signedOn'), '')) as signed_on,
      coalesce(nullif(btrim(s.finance->>'contractNumber'), ''), nullif(btrim(s.data->>'contractNumber'), '')) as contract_number,
      nullif(btrim(s.data->>'baseFee'), '') as base_fee,
      coalesce(nullif(btrim(s.finance->>'currency'), ''), nullif(btrim(s.data->>'currency'), '')) as currency,
      nullif(btrim(s.finance->>'receivedAmount'), '') as received_amount,
      nullif(btrim(s.finance->>'currency'), '') as received_currency,
      coalesce(crm_allocation.operations_date(s.finance->>'receivedOn'), nullif(btrim(s.finance->>'receivedOn'), '')) as received_on,
      s.submitted_at as sort_at
    from crm_allocation.history_submissions s join public.deal_history_records r on r.id = s.history_id
    where not p_pending and s.submitted_at >= v_cutover and crm_allocation.can_view('history', r.id)
  ), queue as (
    select * from leads union all select * from historical
  )
  select coalesce(jsonb_agg(
    (to_jsonb(q) - array['sort_at', 'customer']) || q.customer || crm_allocation.summary(q.source, q.id)
    order by q.sort_at desc nulls last, q.id
  ), '[]'::jsonb) into v_rows
  from queue q;
  return jsonb_build_object('rows', v_rows, 'departments', coalesce((
    select jsonb_agg(jsonb_build_object('category', s.category,'id',d.id,'name',d.name) order by d.name,d.id)
    from crm_allocation.service_departments s join public.ops_departments d on d.id = s.department_id
    where d.is_active and not p_pending
  ), '[]'::jsonb));
end;
$$;
