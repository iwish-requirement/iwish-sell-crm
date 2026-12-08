insert into public.permissions(key,resource,action,name,description,is_system,is_enabled)
values ('contracts.finance_card.resend','contracts','finance_card_resend','发送或补发财务确认卡片',
  '允许在合同资料里手动发送或补发财务卡片',true,true)
on conflict (key) do nothing;

create function public.rpc_deal_finance_card_action(p_lead_id uuid,p_enqueue boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_form public.deal_contract_submissions;
  v_lead public.leads;
  v_recipient crm_allocation.feishu_finance_recipient;
  v_card crm_allocation.feishu_finance_cards;
  v_state text;
  v_new_id uuid;
begin
  select * into v_lead from public.leads where id=p_lead_id;
  if not iwish.can_access_deal_contract_submission(p_lead_id,false) or not coalesce(
    iwish.in_scope_for_lead(v_actor,v_lead,'contracts.finance_card.resend'),false
  ) then
    if p_enqueue then
      raise exception using errcode='42501',message='ERR_NO_PERMISSION:contracts.finance_card.resend';
    end if;
    return 'hidden';
  end if;

  if p_enqueue then
    select * into v_lead from public.leads where id=p_lead_id for update;
    if not iwish.can_access_deal_contract_submission(p_lead_id,false) or not coalesce(
      iwish.in_scope_for_lead(v_actor,v_lead,'contracts.finance_card.resend'),false
    ) then
      raise exception using errcode='42501',message='ERR_NO_PERMISSION:contracts.finance_card.resend';
    end if;
    select * into v_form from public.deal_contract_submissions where lead_id=p_lead_id for update;
  else
    select * into v_form from public.deal_contract_submissions where lead_id=p_lead_id;
  end if;
  if v_form.submitted_at is null then return 'hidden'; end if;
  if nullif(v_form.finance->>'legalName','') is not null and nullif(v_form.finance->>'receivedOn','') is not null then
    return 'complete';
  end if;

  select r.* into v_recipient
  from crm_allocation.feishu_finance_recipient r join public.ops_members m on m.id=r.member_id
  where r.enabled and m.is_active and (m.auth_user_id is null or m.auth_user_id=r.profile_id)
    and crm_allocation.can_receive_finance_card(r.profile_id,v_lead);
  if not found then return 'unavailable'; end if;

  if p_enqueue then
    select * into v_card from crm_allocation.feishu_finance_cards
    where lead_id=p_lead_id and submitted_at=v_form.submitted_at for update;
  else
    select * into v_card from crm_allocation.feishu_finance_cards
    where lead_id=p_lead_id and submitted_at=v_form.submitted_at;
  end if;

  v_state := case
    when v_card.id is null then 'ready'
    when (v_card.profile_id,v_card.member_id) is distinct from (v_recipient.profile_id,v_recipient.member_id) then 'resend'
    when v_card.sent_at>now()-interval '14 days' then 'active'
    when v_card.sent_at is not null then 'resend'
    when v_card.attempts>=5 and (v_card.lease is null or v_card.due_at<=now()) then 'resend'
    else 'pending'
  end;

  if not coalesce(p_enqueue,false) or v_state not in ('ready','resend') then return v_state; end if;

  v_new_id := gen_random_uuid();
  -- A fresh key gives Feishu a new send request ID. Retire the old message mapping at the same time.
  insert into crm_allocation.feishu_finance_cards as existing(id,lead_id,submitted_at,profile_id,member_id)
  values(v_new_id,p_lead_id,v_form.submitted_at,v_recipient.profile_id,v_recipient.member_id)
  on conflict (lead_id,submitted_at) do update
  set id=excluded.id,profile_id=excluded.profile_id,member_id=excluded.member_id,
      message_id=null,sent_at=null,attempts=0,due_at=now(),lease=null,last_error=null
  where existing.id=v_card.id;
  if not found then return 'pending'; end if;
  perform iwish.audit(v_actor,'enqueue_feishu_finance_card','lead',p_lead_id::text,
    case when v_card.id is not null then jsonb_build_object('request_id',v_card.id,'message_id',v_card.message_id,'sent_at',v_card.sent_at) end,
    jsonb_build_object('request_id',v_new_id,'submitted_at',v_form.submitted_at),null);
  return 'enqueued';
end;
$$;

revoke all on function public.rpc_deal_finance_card_action(uuid,boolean) from public,anon,authenticated;
grant execute on function public.rpc_deal_finance_card_action(uuid,boolean) to authenticated;
