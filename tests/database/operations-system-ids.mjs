// 运营系统回传的 systemClientId / systemProjectIds：存储、缺失时沿用、历史留存、旧回传不变、可回滚。
// Run: CRM_PGLITE_MODULE=<@electric-sql/pglite 0.3.15 dist/index.cjs> node tests/database/operations-system-ids.mjs
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { loadAllocationFixture } from "./load-allocation-fixture.mjs"

const require = createRequire(import.meta.url)
const { PGlite } = require(process.env.CRM_PGLITE_MODULE ?? "@electric-sql/pglite")
const db = new PGlite()
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const [admin, lead] = [1, 11].map(uuid)
const json = JSON.stringify
const scalar = async (sql, args) => (await db.query(sql, args)).rows[0]?.value
const read = name => readFile(new URL(`../../supabase/${name}`, import.meta.url), "utf8")
const form = {
  signedOn: "2026-11-19", expectedPaymentOn: "2026-11-25", actualPayment: "未到账", handoffOn: "2026-11-22",
  serviceStartsOn: "2026-11-26", salesperson: "演示销售", companyName: "系统 id 演示客户", contractNumber: "SYS-ID-1",
  website: "https://example.com", mainlandCompanyName: "内地演示", hongKongCompanyName: "香港演示", attachmentStatus: "none",
  category: "演示品类", contactName: "联系人", contactTitle: "采购", phone: "2025550147", email: "t@example.com",
  address: "演示地址", cooperation: "fixed_quarter", baseFee: "0", serviceFees: "Google 0 元", needs: "演示",
  currency: "CNY", services: { performance: ["google"] },
}
const asService = async fn => {
  await db.exec("reset role; set role service_role")
  try { return await fn() } finally { await db.exec("reset role") }
}
const accept = (handoff, body) => asService(() => scalar(
  "select public.rpc_operations_staffing_accept($1,$2,$3) as value", [handoff.id, handoff.department, json({
    handoffId: handoff.id, departmentId: handoff.department, workOrderId: handoff.workOrder, scopeVersion: handoff.scope,
    confirmedAt: "2026-12-09T10:00:00+08:00", projectLead: { id: "pm-1", name: "负责人" },
    staffing: [{ serviceId: "performance/google", members: [{ id: "u1", name: "优化师甲", role: "optimizer" }] }], ...body,
  })]))
const current = async handoff => {
  await db.exec("reset role")
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [admin])
  await db.exec("set role authenticated")
  try {
    return (await scalar("select public.rpc_department_allocation_details('lead',$1) as value", [lead])).handoffs.find(item => item.id === handoff.id)
  } finally { await db.exec("reset role") }
}
const stored = handoff => scalar("select staffing as value from crm_allocation.operations_deliveries where handoff_id=$1", [handoff.id])
const history = handoff => db.query("select version, body from crm_allocation.operations_staffing_history where handoff_id=$1 order by version", [handoff.id]).then(r => r.rows)

try {
  await loadAllocationFixture(db)
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,'a@example.com',$2)", [admin, json({ full_name: "演示管理员", phone: "12345678" })])
  await db.exec("insert into public.teams(id,name) values (8301,'演示团队')")
  await db.query("update public.profiles set status='active',team_id=8301,role_id=(select id from public.roles where name='Admin') where id=$1", [admin])
  await db.query("insert into public.leads(id,team_id,owner_id,created_by,name,stage,status,close_result) values ($1,8301,$2,$2,'系统 id 演示客户','Won','closed','won')", [lead, admin])
  const departments = Object.fromEntries((await db.query("select feishu_department_id,id from public.ops_departments")).rows.map(r => [r.feishu_department_id, r.id]))
  await db.exec(await read("releases/crm_department_allocation_phase_one.sql"))
  const cutoff = await scalar("select required_after as value from crm_allocation.release")
  await db.query("insert into public.deal_contract_submissions(lead_id,draft,submitted,submitted_at) values ($1,$2,$2,$3)", [lead, json(form), cutoff])
  await db.exec("update crm_allocation.operations_release set enabled=true, pilot_lead_id=null, enabled_after=now() - interval '1 day' where singleton")
  await db.query("update public.deal_contract_submissions set submitted_at = now() where lead_id=$1", [lead])
  await db.exec("reset role")
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [admin])
  await db.exec("set role authenticated")
  const submittedAt = await scalar("select submitted_at as value from public.deal_contract_submissions where lead_id=$1", [lead])
  await db.query("select public.rpc_department_allocation_save('lead',$1,$2,0,$3)", [lead, submittedAt, json({ "performance/google": [departments["test-ad2"]] })])
  await db.exec("reset role; set constraints all immediate")

  const row = (await db.query("select h.id, h.department_id, h.scope_version from crm_allocation.handoffs h join crm_allocation.operations_deliveries d on d.handoff_id=h.id")).rows[0]
  assert.ok(row, "delivery was not created")
  const handoff = { id: row.id, department: row.department_id, scope: row.scope_version, workOrder: "OPS-SYS-1" }
  const [claimed] = await asService(async () => (await db.query("select public.rpc_operations_handoffs_claim(1) as value")).rows)
  assert.ok(claimed.value)
  const lease = claimed.value.lease ?? (await db.query("select lease_token from crm_allocation.operations_deliveries where handoff_id=$1", [handoff.id])).rows[0].lease_token
  assert.equal(await asService(() => scalar("select public.rpc_operations_handoff_finish($1,$2,$3,null,false) as value", [handoff.id, lease, handoff.workOrder])), true)

  // 1. 旧版回传（无新字段）：照旧接受，名单里没有这两个键。
  assert.deepEqual(await accept(handoff, { version: 1 }), { accepted: true, version: 1 })
  assert.ok(!("systemClientId" in await stored(handoff)) && !("systemProjectIds" in await stored(handoff)))
  assert.equal((await current(handoff)).staffing.systemClientId, undefined)

  // 2. 带字段：存下、显示、进历史。
  assert.deepEqual(await accept(handoff, { version: 2, systemClientId: "clt_188944c3e248", systemProjectIds: [33, 34] }), { accepted: true, version: 2 })
  let view = (await current(handoff)).staffing
  assert.equal(view.systemClientId, "clt_188944c3e248")
  assert.deepEqual(view.systemProjectIds, [33, 34])
  const entries = await history(handoff)
  assert.equal(entries[1].body.systemClientId, "clt_188944c3e248")
  const shown = (await current(handoff)).staffingHistory
  assert.equal(shown.find(item => item.version === 2).systemClientId, "clt_188944c3e248")
  assert.deepEqual(shown.find(item => item.version === 2).systemProjectIds, [33, 34])

  // 3. 缺失 = 沿用：新版本不带字段，当前值和该版本历史都保留原值，不清空。
  assert.deepEqual(await accept(handoff, { version: 3 }), { accepted: true, version: 3 })
  view = (await current(handoff)).staffing
  assert.equal(view.systemClientId, "clt_188944c3e248")
  assert.deepEqual(view.systemProjectIds, [33, 34])
  assert.deepEqual((await history(handoff))[2].body.systemProjectIds, [33, 34])

  // 4. 带新值 = 以最新为准；只带其中一个，另一个沿用。
  assert.deepEqual(await accept(handoff, { version: 4, systemProjectIds: [33, 34, 35] }), { accepted: true, version: 4 })
  view = (await current(handoff)).staffing
  assert.equal(view.systemClientId, "clt_188944c3e248")
  assert.deepEqual(view.systemProjectIds, [33, 34, 35])

  // 5. 重放：同版本同内容（不带字段也一样）仍 accepted；同版本不同新值冲突。
  assert.deepEqual(await accept(handoff, { version: 4 }), { accepted: true, version: 4 })
  assert.deepEqual(await accept(handoff, { version: 4, systemProjectIds: [99] }), { error: "STAFFING_VERSION_CONFLICT" })
  assert.deepEqual(view.systemProjectIds, [33, 34, 35])

  // 6. 回滚脚本：恢复旧函数后，旧回传照常、不再显示新字段，且不报错。
  await db.exec(await read("rollbacks/operations_system_ids.sql"))
  assert.deepEqual(await accept(handoff, { version: 5 }), { accepted: true, version: 5 })
  assert.equal((await current(handoff)).staffingHistory.find(item => item.version === 2).systemClientId, undefined)
  console.log("Passed operations system id storage, carry-forward, history, replay conflict and rollback.")
} finally {
  await db.close()
}
