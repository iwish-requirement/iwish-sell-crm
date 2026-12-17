// 送运营的报文带上合同资料里已有的联系人、职位、电话、邮箱、公司地址、合同服务结束日期。
// 空的结束日不进报文。同一份报文再入队不升版本，内容变了才重新排队。
// Run: CRM_PGLITE_MODULE=<@electric-sql/pglite 0.3.15 dist/index.cjs> node tests/database/operations-contract-profile.mjs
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
  signedOn: "2026-12-14", expectedPaymentOn: "2026-12-14", actualPayment: "未到账", handoffOn: "2026-12-14",
  serviceStartsOn: "2026-12-14", serviceEndsOn: "2027-03-13", salesperson: "陈菌茵",
  companyName: "武汉诺伊激光科技有限公司", contractNumber: "wish20261214016",
  website: "https://www.lasertherapy.com", mainlandCompanyName: "武汉诺伊激光科技有限公司",
  hongKongCompanyName: "MATELASER LIMITED", shortName: "MATELASER LIMITED", attachmentStatus: "none",
  category: "激光理疗仪", contactName: "苗雄飞", contactTitle: "独立站负责人", phone: "18571583344",
  email: "xiongfei.miao@rheinlaser.com", address: "湖北省武汉市东湖高新区高新大道未来科技城E2栋8楼",
  cooperation: "fixed_quarter", baseFee: "13989.4", serviceFees: "效果营销 13989.4", needs: "独立站获客",
  currency: "CNY", services: { performance: ["google"] },
}

try {
  await loadAllocationFixture(db)
  await db.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,'a@example.com',$2)", [admin, json({ full_name: "演示管理员", phone: "12345678" })])
  await db.exec("insert into public.teams(id,name) values (8301,'演示团队')")
  await db.query("update public.profiles set status='active',team_id=8301,role_id=(select id from public.roles where name='Admin') where id=$1", [admin])
  await db.query("insert into public.leads(id,team_id,owner_id,created_by,name,stage,status,close_result) values ($1,8301,$2,$2,'武汉诺伊激光科技有限公司','Won','closed','won')", [lead, admin])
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

  const row = (await db.query(`
    select h.assignment_id, d.payload, d.version
    from crm_allocation.handoffs h
    join crm_allocation.operations_deliveries d on d.handoff_id = h.id
  `)).rows[0]
  assert.ok(row, "delivery was not created")
  assert.equal(row.payload.contactName, "苗雄飞")
  assert.equal(row.payload.contactTitle, "独立站负责人")
  assert.equal(row.payload.phone, "18571583344")
  assert.equal(row.payload.email, "xiongfei.miao@rheinlaser.com")
  assert.equal(row.payload.address, "湖北省武汉市东湖高新区高新大道未来科技城E2栋8楼")
  assert.equal(row.payload.serviceEndsOn, "2027-03-13")
  assert.equal(Number(row.version), 1)
  assert.equal(await scalar("select crm_allocation.operations_date('') is null as value"), true)
  assert.equal(await scalar("select crm_allocation.operations_date('2026/12/14') as value"), "2026-12-14")

  await db.query("select crm_allocation.enqueue_operations_assignment($1)", [row.assignment_id])
  const same = (await db.query("select version, payload->>'address' as address from crm_allocation.operations_deliveries")).rows[0]
  assert.equal(Number(same.version), 1)

  const cleared = { ...form, serviceEndsOn: "", contactName: "  ", address: "新地址" }
  await db.query("update public.deal_contract_submissions set submitted = $2 where lead_id = $1", [lead, json(cleared)])
  await db.query("select crm_allocation.enqueue_operations_assignment($1)", [row.assignment_id])
  const next = (await db.query("select version, state, payload from crm_allocation.operations_deliveries")).rows[0]
  assert.equal(Number(next.version), 2)
  assert.equal(next.state, "queued")
  assert.equal(next.payload.address, "新地址")
  assert.equal(next.payload.serviceEndsOn, undefined)
  assert.equal(next.payload.contactName, undefined)
  console.log("Passed operations contract profile payload, blank end date, and resend.")
} finally {
  await db.close()
}
