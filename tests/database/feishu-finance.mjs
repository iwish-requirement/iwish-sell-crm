import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { loadAllocationFixture } from "./load-allocation-fixture.mjs"

const require = createRequire(import.meta.url)
const { PGlite } = require(process.env.CRM_PGLITE_MODULE ?? "@electric-sql/pglite")
const db = new PGlite()
const id = (key) => `00000000-0000-4000-8000-${String(key).padStart(12, "0")}`
const [operator, lead, member, priorLead] = [1, 10, 20, 11].map(id)
const query = async (sql, args) => (await db.query(sql, args)).rows
const value = async (sql, args) => (await query(sql, args))[0].value
const confirm = (openId, values) => value(
  "select public.rpc_feishu_finance_confirm('om_demo',$1,$2) as value",
  [openId, JSON.stringify(values)],
)
const persisted = () => value("select version as value from public.deal_contract_submissions where lead_id=$1", [lead])
const noPermission = (error) => error.code === "42501"

try {
  await loadAllocationFixture(db)
  await query("insert into auth.users(id,email,raw_user_meta_data) values($1,'operator@example.com',$2)", [
    operator, JSON.stringify({ full_name: "财务卡片演示人员", phone: "12345678" }),
  ])
  await query("insert into public.teams(id,name) values(8201,'测试团队')")
  await query("update public.profiles set status='active',team_id=8201,role_id=(select id from public.roles where name='SuperAdmin') where id=$1", [operator])
  await query("insert into public.ops_members(id,feishu_user_id,full_name) values($1,'ou_demo','财务卡片演示人员')", [member])
  for (const key of [lead, priorLead]) {
    await query("insert into public.leads(id,owner_id,created_by,team_id,name,status,stage,close_result,follow_up_stage) " +
      "values($1,$2,$2,8201,'演示成交','closed','Won','won','won')", [key, operator])
  }
  const form = { companyName: "演示客户", contractNumber: "DEMO-FINANCE", signedOn: "2026-11-15", currency: "CNY" }
  await query("insert into public.deal_contract_submissions(lead_id,submitted,submitted_at) values($1,$2,now())", [priorLead, JSON.stringify(form)])
  assert.equal(await value("select count(*)::int as value from crm_allocation.feishu_finance_cards"), 0)
  await query("insert into crm_allocation.feishu_finance_recipient(profile_id,member_id,enabled) values($1,$2,true)", [operator, member])
  await query("insert into public.deal_contract_submissions(lead_id,draft) values($1,$2)", [lead, JSON.stringify(form)])
  assert.equal(await value("select count(*)::int as value from crm_allocation.feishu_finance_cards"), 0)
  await query("update public.deal_contract_submissions set submitted=draft,submitted_at=now() where lead_id=$1", [lead])
  await query("update public.deal_contract_submissions set submitted_at=submitted_at where lead_id=$1", [lead])
  assert.equal(await value("select count(*)::int as value from crm_allocation.feishu_finance_cards"), 1)
  assert.equal(await value("select iwish.has_permission($1,'contracts.finance.confirm') as value", [operator]), false)

  await db.exec("set role authenticated")
  await assert.rejects(query("select public.rpc_feishu_finance_claim()"), noPermission)
  await assert.rejects(confirm("ou_demo", { legalName: "演示公司" }), noPermission)
  await db.exec("reset role; set role service_role")
  const card = await value("select public.rpc_feishu_finance_claim() as value")
  assert.equal(card.leadId, lead)
  assert.equal(card.openId, "ou_demo")
  assert.equal((await query("select public.rpc_feishu_finance_claim()")).length, 0)
  assert.equal(await value("select public.rpc_feishu_finance_finish($1,$2,'om_demo',null) as value", [card.id, card.lease]), true)
  await assert.rejects(confirm("ou_other", { legalName: "演示公司" }), noPermission)
  await assert.rejects(confirm("ou_demo", { currency: "CNY" }), /ERR_VALIDATION/)
  await assert.rejects(confirm("ou_demo", { receivedOn: "2099-01-01", receivedAmount: "200", currency: "CNY" }), /ERR_VALIDATION/)
  const signing = await confirm("ou_demo", { legalName: "演示公司" })
  assert.equal(signing.legalName, "演示公司")
  assert.equal(signing.receivedOn, null)
  const receipt = { receivedOn: "2026-11-20", receivedAmount: "200.00", currency: "CNY" }
  const result = await confirm("ou_demo", receipt)
  assert.equal(result.receivedAmount, "200.00")
  assert.equal(result.legalName, "演示公司")
  assert.deepEqual(await confirm("ou_demo", receipt), result)
  await assert.rejects(confirm("ou_demo", { ...receipt, receivedAmount: "400" }), /ERR_STATE/)
  await db.exec("reset role")
  assert.equal(await persisted(), 3)
  assert.equal(await value("select follow_up_stage as value from public.leads where id=$1", [lead]), "payment_received")
  assert.equal(await value("select count(*)::int as value from public.audit_logs where action='feishu_finance_confirm' and actor_id=$1", [operator]), 2)
  await query("update public.deal_contract_submissions set submitted_at=now() + interval '1 second' where lead_id=$1", [lead])
  await db.exec("set role service_role")
  await assert.rejects(confirm("ou_demo", receipt), /ERR_STATE/)
  await db.exec("reset role")
  const action = (enqueue = false) => value(
    "select public.rpc_deal_finance_card_action($1,$2) as value", [priorLead, enqueue],
  )
  await query("select set_config('request.jwt.claim.sub',$1,false)", [operator])
  await db.exec("set role authenticated")
  assert.equal(await action(), "hidden")
  await assert.rejects(action(true), noPermission)
  await db.exec("reset role")
  await query("insert into public.user_permissions(user_id,permission_key,effect,scope_type) values($1,'contracts.finance_card.resend','allow','org')", [operator])
  await db.exec("set role authenticated")
  assert.equal(await action(), "ready")
  assert.equal(await action(true), "enqueued")
  assert.equal(await action(true), "pending")
  await db.exec("reset role; set role service_role")
  const original = await value("select public.rpc_feishu_finance_claim() as value")
  assert.equal(original.leadId, priorLead)
  assert.equal(await value("select public.rpc_feishu_finance_finish($1,$2,'om_original',null) as value", [original.id,original.lease]), true)
  await db.exec("reset role; set role authenticated")
  assert.equal(await action(true), "active")
  await db.exec("reset role")
  await query("update crm_allocation.feishu_finance_cards set sent_at=now()-interval '14 days' where id=$1", [original.id])
  await db.exec("set role authenticated")
  assert.equal(await action(), "resend")
  assert.equal(await action(true), "enqueued")
  await db.exec("reset role; set role service_role")
  const replacement = await value("select public.rpc_feishu_finance_claim() as value")
  assert.notEqual(replacement.id, original.id)
  assert.equal(replacement.leadId, priorLead)
  await assert.rejects(value("select public.rpc_feishu_finance_confirm('om_original','ou_demo',$1) as value",
    [JSON.stringify({ legalName: "演示公司" })]), noPermission)
  await db.exec("reset role")
  assert.equal(await value("select version as value from public.deal_contract_submissions where lead_id=$1", [priorLead]), 1)
  assert.equal(await value("select count(*)::int as value from public.audit_logs where action='enqueue_feishu_finance_card' and target_id=$1::text", [priorLead]), 2)
  console.log("Passed Feishu finance dispatch, callback, role permissions, manual send and resend after 14 days.")
} catch (error) {
  console.error(error.message, error.code, error.detail)
  process.exitCode = 1
} finally {
  await db.close()
}
