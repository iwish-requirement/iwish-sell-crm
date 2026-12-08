
create table crm_allocation.feishu_finance_recipient (
  singleton boolean primary key default true check (singleton),
  profile_id uuid not null references public.profiles(id),
  member_id uuid not null references public.ops_members(id),
  enabled boolean not null default false
);

create table crm_allocation.feishu_finance_cards (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  submitted_at timestamptz not null,
  profile_id uuid not null references public.profiles(id),
  member_id uuid not null references public.ops_members(id),
  message_id text unique,
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  lease uuid,
  sent_at timestamptz,
  last_error text,
  unique (lead_id, submitted_at)
);

alter table crm_allocation.feishu_finance_recipient enable row level security;
alter table crm_allocation.feishu_finance_cards enable row level security;
revoke all on crm_allocation.feishu_finance_recipient, crm_allocation.feishu_finance_cards from public, anon, authenticated;

create function crm_allocation.can_receive_finance_card(p_profile_id uuid, p_lead public.leads)
returns boolean language sql stable set search_path = '' as $$
  select p_lead.status = 'closed' and p_lead.close_result in ('won','成交')
    and not coalesce(p_lead.is_deleted,false)
    and iwish.has_permission(p_profile_id,'contracts.read')
    and iwish.has_permission(p_profile_id,'leads.fields.read_sensitive')
    and iwish.in_scope_for_lead(p_profile_id,p_lead,'leads.read');
$$;

create function crm_allocation.queue_feishu_finance_card() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.submitted_at is null or (tg_op='UPDATE' and old.submitted_at is not distinct from new.submitted_at) then
    return null;
  end if;
  insert into crm_allocation.feishu_finance_cards(lead_id,submitted_at,profile_id,member_id)
  select new.lead_id,new.submitted_at,r.profile_id,r.member_id
  from crm_allocation.feishu_finance_recipient r
  join public.ops_members m on m.id=r.member_id and m.is_active
  where r.enabled and iwish.is_active_user(r.profile_id)
    and (m.auth_user_id is null or m.auth_user_id=r.profile_id)
    and (nullif(new.finance->>'legalName','') is null or nullif(new.finance->>'receivedOn','') is null)
  on conflict (lead_id,submitted_at) do nothing;
  return null;
end;
$$;

-- The signing trigger runs before this trigger. Neither finance dispatch nor a finance response blocks allocation.
create trigger queue_feishu_finance_card
after insert or update of submitted_at on public.deal_contract_submissions
for each row execute function crm_allocation.queue_feishu_finance_card();

create function public.rpc_feishu_finance_claim()
returns setof jsonb language sql security definer set search_path = '' as $$
  with eligible as (
    select c.id,m.feishu_user_id,l.name as lead_name,s.submitted,s.finance
    from crm_allocation.feishu_finance_cards c
    join crm_allocation.feishu_finance_recipient r on r.enabled and r.profile_id=c.profile_id and r.member_id=c.member_id
    join public.ops_members m on m.id=c.member_id and m.is_active and (m.auth_user_id is null or m.auth_user_id=c.profile_id)
    join public.leads l on l.id=c.lead_id
    join public.deal_contract_submissions s on s.lead_id=l.id and s.submitted_at=c.submitted_at
    where c.message_id is null and c.due_at<=now() and c.attempts<5
      and crm_allocation.can_receive_finance_card(c.profile_id,l)
      and (nullif(s.finance->>'legalName','') is null or nullif(s.finance->>'receivedOn','') is null)
    order by c.due_at,c.id limit 10 for update of c skip locked
  )
  update crm_allocation.feishu_finance_cards c
  set lease=gen_random_uuid(),due_at=now()+interval '3 minutes',attempts=c.attempts+1
  from eligible e where e.id=c.id
  returning jsonb_build_object('id',c.id,'lease',c.lease,'openId',e.feishu_user_id,'leadId',c.lead_id,
    'company',coalesce(nullif(e.submitted->>'companyName',''),e.lead_name),
    'contractNumber',coalesce(nullif(e.finance->>'contractNumber',''),e.submitted->>'contractNumber'),
    'legalName',e.finance->>'legalName','receivedOn',e.finance->>'receivedOn',
    'receivedAmount',e.finance->>'receivedAmount','currency',coalesce(e.finance->>'currency',e.submitted->>'currency'));
$$;

create function public.rpc_feishu_finance_finish(p_id uuid,p_lease uuid,p_message_id text,p_error text)
returns boolean language sql security definer set search_path = '' as $$
  with saved as (
    update crm_allocation.feishu_finance_cards
    set message_id=p_message_id,lease=null,
        sent_at=case when p_message_id is not null then now() end,
        last_error=case when p_message_id is null then left(p_error,120) end
    where id=p_id and lease=p_lease and message_id is null
    returning 1
  )
  select exists(select 1 from saved);
$$;

create function iwish.apply_deal_contract_finance(p_lead_id uuid, p_values jsonb)
returns void language plpgsql set search_path = ''
as $$
declare
  v_key text;
  v_value jsonb;
begin
  if jsonb_typeof(p_values) is distinct from 'object' or p_values = '{}'::jsonb or octet_length(p_values::text) > 16000
    then raise exception 'ERR_VALIDATION:deal_contract_finance'; end if;
  for v_key, v_value in select key, value from jsonb_each(p_values) loop
    if v_key not in ('contractNumber','signedOn','legalName','baseFee','currency','actualPayment','receivedOn','receivedAmount','grossProfit')
      or jsonb_typeof(v_value) <> 'string' or nullif(btrim(v_value #>> '{}'), '') is null
    then raise exception 'ERR_VALIDATION:deal_contract_finance'; end if;
    if v_key in ('baseFee','receivedAmount') and (v_value #>> '{}') !~ '^[0-9]{1,14}(\.[0-9]{1,2})?$'
      then raise exception 'ERR_VALIDATION:deal_contract_amount'; end if;
    if v_key = 'grossProfit' and (v_value #>> '{}') !~ '^-?[0-9]{1,14}(\.[0-9]{1,2})?$'
      then raise exception using errcode = '22023', message = 'ERR_VALIDATION:deal_contract_gross_profit'; end if;
    if v_key in ('signedOn','receivedOn') then
      if (v_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'ERR_VALIDATION:deal_contract_date'; end if;
      perform (v_value #>> '{}')::date;
    end if;
    if v_key = 'currency' and (v_value #>> '{}') !~ '^[A-Z]{3}$'
      then raise exception 'ERR_VALIDATION:deal_contract_currency'; end if;
  end loop;
  if p_values ? 'grossProfit' and not (p_values ? 'currency') then
    raise exception using errcode = '22023', message = 'ERR_VALIDATION:deal_contract_gross_profit_currency';
  end if;
  if p_values ? 'grossProfit' then
    p_values := (p_values - 'currency') || jsonb_build_object('grossProfitCurrency',p_values->>'currency')
      || case when p_values ? 'receivedOn' then jsonb_build_object('currency',p_values->>'currency') else '{}'::jsonb end;
  end if;
  if (p_values ? 'receivedOn') <> (p_values ? 'receivedAmount')
    then raise exception 'ERR_VALIDATION:deal_contract_receipt'; end if;
  if p_values ? 'receivedOn' then
    p_values := p_values || jsonb_build_object('actualPayment', p_values->>'receivedOn');
  end if;
  if p_values ? 'receivedOn' and (
    (p_values->>'receivedAmount')::numeric <= 0
    or (p_values->>'receivedOn')::date > iwish.crm_today()
  ) then raise exception using errcode='22023',message='ERR_VALIDATION:deal_contract_receipt'; end if;
  update public.deal_contract_submissions
  set finance = finance || p_values, finance_confirmed_at = now(), version = version + 1
  where lead_id = p_lead_id and submitted_at is not null;
  if not found then raise exception 'ERR_STATE:deal_contract_not_submitted'; end if;
end;
$$;

create or replace function public.rpc_deal_contract_submission_confirm_finance(p_lead_id uuid,p_values jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.leads where id=p_lead_id for update;
  if not iwish.can_confirm_deal_contract_finance(p_lead_id) then
    raise exception using errcode='42501', message='ERR_NO_PERMISSION:contracts.finance.confirm';
  end if;
  perform iwish.apply_deal_contract_finance(p_lead_id,p_values);
end;
$$;

-- The app authenticates the Feishu callback before calling this service-only function.
-- The database binds the callback to the configured recipient and the sent message.
create function public.rpc_feishu_finance_confirm(p_message_id text,p_open_id text,p_values jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_card crm_allocation.feishu_finance_cards;
  v_lead public.leads;
  v_form public.deal_contract_submissions;
  v_previous_actor text;
begin
  select c.* into v_card
  from crm_allocation.feishu_finance_cards c
  join crm_allocation.feishu_finance_recipient r on r.enabled and r.profile_id=c.profile_id and r.member_id=c.member_id
  join public.ops_members m on m.id=c.member_id and m.is_active and (m.auth_user_id is null or m.auth_user_id=c.profile_id)
  where c.message_id=p_message_id and m.feishu_user_id=p_open_id
    and c.sent_at>now()-interval '14 days';
  if not found then
    raise exception using errcode='42501', message='ERR_NO_PERMISSION:finance_card';
  end if;

  select * into v_lead from public.leads where id=v_card.lead_id for update;
  if not coalesce(crm_allocation.can_receive_finance_card(v_card.profile_id,v_lead),false) then
    raise exception using errcode='42501', message='ERR_NO_PERMISSION:finance_card';
  end if;
  select * into v_form from public.deal_contract_submissions where lead_id=v_card.lead_id for update;
  if v_form.submitted_at is distinct from v_card.submitted_at then
    raise exception 'ERR_STATE:finance_card_stale';
  end if;

  if jsonb_typeof(p_values) is distinct from 'object'
    or not (((p_values ? 'legalName') and (p_values - 'legalName')='{}')
      or (p_values ?& array['receivedOn','receivedAmount','currency']
        and (p_values - array['receivedOn','receivedAmount','currency'])='{}')) then
    raise exception 'ERR_VALIDATION:finance_card';
  end if;

  if not v_form.finance @> p_values then
    if (p_values ? 'legalName' and nullif(v_form.finance->>'legalName','') is not null)
      or (p_values ? 'receivedOn' and (nullif(v_form.finance->>'receivedOn','') is not null
        or nullif(v_form.finance->>'receivedAmount','') is not null)) then
      raise exception 'ERR_STATE:finance_card_already_confirmed';
    end if;
    v_previous_actor := current_setting('request.jwt.claim.sub',true);
    perform set_config('request.jwt.claim.sub',v_card.profile_id::text,true);
    perform iwish.apply_deal_contract_finance(v_card.lead_id,p_values);
    perform set_config('request.jwt.claim.sub',coalesce(v_previous_actor,''),true);
    perform iwish.audit(v_card.profile_id,'feishu_finance_confirm','lead',v_card.lead_id::text,
      null,jsonb_build_object('fields',array(select jsonb_object_keys(p_values))),null);
    v_form.finance := v_form.finance || p_values;
  end if;

  return jsonb_build_object('leadId',v_card.lead_id,'company',coalesce(nullif(v_form.submitted->>'companyName',''),v_lead.name),
    'contractNumber',coalesce(nullif(v_form.finance->>'contractNumber',''),v_form.submitted->>'contractNumber'),
    'legalName',v_form.finance->>'legalName','receivedOn',v_form.finance->>'receivedOn',
    'receivedAmount',v_form.finance->>'receivedAmount','currency',coalesce(v_form.finance->>'currency',v_form.submitted->>'currency'));
end;
$$;

revoke all on function iwish.apply_deal_contract_finance(uuid,jsonb),
  crm_allocation.can_receive_finance_card(uuid,public.leads), crm_allocation.queue_feishu_finance_card()
  from public, anon, authenticated, service_role;
revoke all on function public.rpc_feishu_finance_claim(),public.rpc_feishu_finance_finish(uuid,uuid,text,text),
  public.rpc_feishu_finance_confirm(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.rpc_feishu_finance_claim(),public.rpc_feishu_finance_finish(uuid,uuid,text,text),
  public.rpc_feishu_finance_confirm(text,text,jsonb) to service_role;
