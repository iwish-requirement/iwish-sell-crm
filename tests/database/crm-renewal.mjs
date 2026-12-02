import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { loadAllocationFixture } from "./load-allocation-fixture.mjs"

// 续约推单（2026-12-02）：合同服务结束日期、「续约」建单、送运营 payload（source / contractKind = renewal）。
const require = createRequire(import.meta.url)
const { PGlite } = require(process.env.CRM_PGLITE_MODULE ?? "@electric-sql/pglite")
const db = new PGlite()
const id = (key) => "00000000-0000-4000-8000-" + String(key).padStart(12, "0")
const [admin, sales, root] = [1, 2, 11].map(id)
const json = JSON.stringify
const rows = async (sql, args) => (await db.query(sql, args)).rows
const value = async (sql, args) => (await rows(sql, args))[0]?.value
const as = (actor, sql, args) => db.transaction(async (tx) => {
  await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [actor])
  await tx.exec("set local role authenticated")
  return (await tx.query(sql, args)).rows[0]?.value
})

try {
  await loadAllocationFixture(db)
  await db.exec("insert into public.teams(id,name) values (8131,'续约测试团队')")
  for (const [user, name, role] of [[admin, "演示管理员", "Admin"], [sales, "演示销售", "Sales"]]) {
    await rows("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)", [user, user + "@example.com", json({ full_name: name, phone: user.slice(-8) })])
    await rows("update public.profiles set status='active',team_id=8131,role_id=(select id from public.roles where name=$2) where id=$1", [user, role])
  }
  await db.exec(await readFile(new URL("../../supabase/releases/crm_department_allocation_phase_one.sql", import.meta.url), "utf8"))
  await db.exec("update crm_allocation.operations_release set enabled=true, pilot_lead_id=null, enabled_after=now()-interval '1 day' where singleton")
  const ad2 = await value("select id as value from public.ops_departments where feishu_department_id='test-ad2'")
  const day = await value("select iwish.crm_today()::text as value")

  const contract = {
    signedOn: day, expectedPaymentOn: day, handoffOn: day, serviceStartsOn: "2026-01-01", serviceEndsOn: "2026-12-31",
    actualPayment: "未到账", salesperson: "演示销售", mainlandCompanyName: "续约演示公司", hongKongCompanyName: "暂无",
    shortName: "续约演示", contractNumber: "RENEW-FIRST-01", website: "暂无网站", category: "演示品类", contactName: "客户",
    contactTitle: "采购", phone: "12345678", email: "customer@example.com", address: "演示地址",
    cooperation: "fixed_quarter", baseFee: "100", serviceFees: "Google 100", services: { performance: ["google"] },
    needs: "演示续约", currency: "CNY", attachmentStatus: "none",
  }
  const save = async (lead, data, confirm) => {
    const version = (await value("select version as value from public.deal_contract_submissions where lead_id=$1", [lead])) ?? 0
    return as(sales, "select to_jsonb(public.rpc_deal_contract_submission_save($1,$2,'[]'::jsonb,$3,$4)) as value",
      [lead, json(data), version, confirm])
  }
  const allocate = async (lead) => {
    const submittedAt = await value("select submitted_at as value from public.deal_contract_submissions where lead_id=$1", [lead])
    await as(admin, "select public.rpc_department_allocation_save('lead',$1,$2,0,$3) as value",
      [lead, submittedAt, json({ "performance/google": [ad2] })])
    return value("select d.payload as value from crm_allocation.operations_deliveries d join crm_allocation.handoffs h on h.id=d.handoff_id " +
      "join crm_allocation.assignments a on a.id=h.assignment_id where a.lead_id=$1", [lead])
  }

  await rows("insert into public.leads(id,team_id,owner_id,created_by,name,stage,follow_up_stage) values ($1,8131,$2,$2,'续约演示客户','L1','contract_review')", [root, sales])
  await save(root, contract, true)
  assert.equal(await value("select status as value from public.leads where id=$1", [root]), "closed")
  const first = await allocate(root)
  assert.equal(first.source, "lead")
  assert.equal(first.contractKind, "initial")
  assert.equal(first.serviceStartsOn, "2026-01-01")
  assert.equal(first.serviceEndsOn, "2026-12-31")
  assert.equal("renewsHandoffId" in first, false)

  // 结束日期早于开始日期不让确认；不填结束日期时 payload 里没有这个字段。
  const renewal = await as(sales, "select public.rpc_deal_renewal_create($1) as value", [root])
  const draft = await value("select draft as value from public.deal_contract_submissions where lead_id=$1", [renewal])
  assert.equal(draft.serviceStartsOn, "2027-01-01")
  assert.deepEqual(draft.services, { performance: ["google"] })
  assert.equal(draft.cooperation, "fixed_quarter")
  assert.equal(draft.contractNumber, undefined)
  assert.deepEqual(await rows("select name,parent_lead_id,contract_kind,follow_up_stage from public.leads where id=$1", [renewal]),
    [{ name: "续约演示客户 · 续约 1", parent_lead_id: root, contract_kind: "renewal", follow_up_stage: "contract_review" }])
  const renewalForm = { ...contract, contractNumber: "RENEW-SECOND-02", serviceStartsOn: "2027-01-01", serviceEndsOn: "2026-06-30" }
  await assert.rejects(() => save(renewal, renewalForm, true), /ERR_VALIDATION:deal_contract_date/)
  await save(renewal, { ...renewalForm, serviceEndsOn: "2027-12-31" }, true)
  assert.equal(await value("select follow_up_stage as value from public.leads where id=$1", [renewal]), "won")
  const renewed = await allocate(renewal)
  assert.equal(renewed.source, "renewal")
  assert.equal(renewed.contractKind, "renewal")
  assert.equal(renewed.parentDealId, root)
  assert.equal(renewed.renewsHandoffId, first.id)
  assert.equal(renewed.renewsContractNumber, "RENEW-FIRST-01")
  assert.equal(renewed.contractNumber, "RENEW-SECOND-02")
  assert.equal(renewed.serviceStartsOn, "2027-01-01")
  assert.equal(renewed.serviceEndsOn, "2027-12-31")
  assert.equal(renewed.department.id, ad2)

  // 第二次续约接上一期（第一次续约）的结束日和工单。
  const again = await as(sales, "select public.rpc_deal_renewal_create($1) as value", [renewal])
  assert.equal((await value("select draft as value from public.deal_contract_submissions where lead_id=$1", [again])).serviceStartsOn, "2028-01-01")
  assert.equal(await value("select name as value from public.leads where id=$1", [again]), "续约演示客户 · 续约 2")
  await save(again, { ...contract, contractNumber: "RENEW-THIRD-03", serviceStartsOn: "2028-01-01", serviceEndsOn: "" }, true)
  const third = await allocate(again)
  assert.equal(third.renewsHandoffId, renewed.id)
  assert.equal(third.renewsContractNumber, "RENEW-SECOND-02")
  assert.equal("serviceEndsOn" in third, false)

  // 追加合同照旧是 addon、source=lead，不带续约字段。
  const addon = await as(sales, "select public.rpc_deal_addon_create($1) as value", [root])
  const { serviceEndsOn: _omit, ...withoutEnd } = contract
  await save(addon, { ...withoutEnd, contractNumber: "RENEW-ADDON-04" }, true)
  const added = await allocate(addon)
  assert.equal(added.source, "lead")
  assert.equal(added.contractKind, "addon")
  assert.equal(added.parentDealId, root)
  assert.equal("serviceEndsOn" in added, false)
  assert.equal("renewsHandoffId" in added, false)
  assert.equal("renewsContractNumber" in added, false)
  assert.equal(await value("select contract_kind as value from public.leads where id=$1", [addon]), null)

  await assert.rejects(() => rows("update public.leads set contract_kind='renewal', parent_lead_id=null where id=$1", [root]), /leads_contract_kind_check/)
  console.log("Passed renewal creation and prefill, service end date validation, renewal / add-on / initial operations payloads.")
} finally {
  await db.close()
}
