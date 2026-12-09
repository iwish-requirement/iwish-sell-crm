-- 续费中心 11 节点双通道提醒（Phase 3）：
-- 1. 提醒节点：到期前 45 / 30 / 20 / 15 / 7 / 6 / 5 / 4 / 3 / 2 / 1 天，仅发负责销售本人；
-- 2. 系统内通知表 public.crm_notifications + 客户端拉取/已读 RPC；
-- 3. 提醒发送日志表 public.crm_renewal_reminder_logs（按 lead_id + target_end_date + milestone_days 去重防重）；
-- 4. 服务端定时扫描 RPC public.rpc_renewal_reminder_due_targets（解析负责销售飞书 open_id 并排除已续费/已失效记录）。

alter table public.profiles add column if not exists feishu_open_id text;

create table if not exists public.crm_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  category text not null default 'renewal_reminder',
  title text not null,
  body text not null,
  link_path text,
  entity_type text,
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  dedupe_key text unique,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_crm_notifications_recipient_created
  on public.crm_notifications(recipient_id, created_at desc);
create index if not exists idx_crm_notifications_recipient_unread
  on public.crm_notifications(recipient_id) where read_at is null;

alter table public.crm_notifications enable row level security;

drop policy if exists crm_notifications_select_own on public.crm_notifications;
create policy crm_notifications_select_own on public.crm_notifications
  for select to authenticated
  using (recipient_id = auth.uid());

drop policy if exists crm_notifications_update_own on public.crm_notifications;
create policy crm_notifications_update_own on public.crm_notifications
  for update to authenticated
  using (recipient_id = auth.uid())
  with check (recipient_id = auth.uid());

create table if not exists public.crm_renewal_reminder_logs (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  target_end_date date not null,
  milestone_days integer not null check (milestone_days in (45, 30, 20, 15, 7, 6, 5, 4, 3, 2, 1)),
  in_app_notification_id uuid references public.crm_notifications(id) on delete set null,
  feishu_status text not null default 'pending'
    check (feishu_status in ('pending', 'sent', 'missing_open_id', 'not_configured', 'failed')),
  feishu_message_id text,
  feishu_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lead_id, target_end_date, milestone_days)
);

create index if not exists idx_crm_renewal_reminder_logs_status
  on public.crm_renewal_reminder_logs(feishu_status, created_at desc);

alter table public.crm_renewal_reminder_logs enable row level security;

-- 客户端：拉取当前登录人的站内通知列表与未读数
create or replace function public.rpc_crm_notifications_list(p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_unread integer;
  v_items jsonb;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:notifications';
  end if;

  select count(*) into v_unread
  from public.crm_notifications
  where recipient_id = auth.uid() and read_at is null;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', n.id,
      'category', n.category,
      'title', n.title,
      'body', n.body,
      'linkPath', n.link_path,
      'entityType', n.entity_type,
      'entityId', n.entity_id,
      'metadata', n.metadata,
      'readAt', n.read_at,
      'createdAt', n.created_at
    )
    order by n.created_at desc
  ), '[]'::jsonb) into v_items
  from (
    select *
    from public.crm_notifications
    where recipient_id = auth.uid()
    order by created_at desc
    limit v_limit
  ) n;

  return jsonb_build_object('unreadCount', v_unread, 'items', v_items);
end;
$$;
revoke all on function public.rpc_crm_notifications_list(integer) from public, anon;
grant execute on function public.rpc_crm_notifications_list(integer) to authenticated;

-- 客户端：标记指定通知或全部通知为已读
create or replace function public.rpc_crm_notifications_mark_read(p_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_updated integer := 0;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'ERR_NO_PERMISSION:notifications';
  end if;

  if p_ids is null then
    update public.crm_notifications
    set read_at = now()
    where recipient_id = auth.uid() and read_at is null;
  else
    update public.crm_notifications
    set read_at = now()
    where recipient_id = auth.uid() and read_at is null and id = any(p_ids);
  end if;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;
revoke all on function public.rpc_crm_notifications_mark_read(uuid[]) from public, anon;
grant execute on function public.rpc_crm_notifications_mark_read(uuid[]) to authenticated;

-- 服务端定时任务：筛选今日命中 45/30/20/15/7/6/5/4/3/2/1 天节点、尚未闭环、尚未送达完成的续费提醒目标（仅发负责销售本人）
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
             then crm_allocation.operations_date(s.submitted->>'serviceEndsOn')::date end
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
      -- 若已存在财务确认到账的续约单，自动停发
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
revoke all on function public.rpc_renewal_reminder_due_targets(date) from public, anon, authenticated;
grant execute on function public.rpc_renewal_reminder_due_targets(date) to service_role;
