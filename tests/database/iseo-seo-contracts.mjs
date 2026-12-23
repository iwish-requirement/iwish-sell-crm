// 只读 SEO 合同同步 RPC 验证：权限边界、首签/续约/追加/历史记录、多服务打包、SEM 开关、旧合同到期日回退、旧部门回退、软删排除、增量游标与分页。
// Run: CRM_PGLITE_MODULE=<@electric-sql/pglite 0.3.15 dist/index.cjs> node tests/database/iseo-seo-contracts.mjs
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { loadAllocationFixture } from "./load-allocation-fixture.mjs"

const require = createRequire(import.meta.url)
const { PGlite } = require(process.env.CRM_PGLITE_MODULE ?? "@electric-sql/pglite")
const db = new PGlite()
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const [
  admin,
  seoInitial,
  seoBundled,
  seoRenewal,
  seoAddon,
  semOnly,
  nonSeo,
  deletedSeo,
  legacyEndLead,
  legacyDeptLead,
  historySeo,
  historyUnpublished,
] = [1, 101, 102, 103, 104, 105, 106, 107, 108, 109, 201, 202].map(uuid)
const json = JSON.stringify
const scalar = async (sql, args) => (await db.query(sql, args)).rows[0]?.value

const asRole = async (role, fn, sub = null) => {
  await db.exec("reset role")
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [sub ?? ""])
  await db.exec(`set role ${role}`)
  try {
    return await fn()
  } finally {
    await db.exec("reset role")
    await db.query("select set_config('request.jwt.claim.sub','',false)")
  }
}

const callRpc = (args = {}) =>
  asRole("service_role", () =>
    scalar("select public.rpc_iseo_seo_contracts($1,$2,$3,$4,$5) as value", [
      args.updatedSince ?? null,
      args.includeHistory ?? true,
      args.includeSem ?? false,
      args.limit ?? 100,
      args.offset ?? 0,
    ]),
  )

const baseForm = overrides => ({
  signedOn: "2026-11-10",
  expectedPaymentOn: "2026-11-15",
  actualPayment: "未到账",
  handoffOn: "2026-11-12",
  serviceStartsOn: "2026-12-01",
  serviceEndsOn: "2027-05-31",
  salesperson: "演示销售",
  companyName: "默认公司",
  mainlandCompanyName: "默认大陆公司",
  hongKongCompanyName: "默认香港公司",
  shortName: "默认简称",
  contractNumber: "SEO-DEFAULT",
  website: "https://seo-default.example.com",
  category: "工业品",
  contactName: "张经理",
  contactTitle: "市场总监",
  phone: "13800138000",
  email: "seo@example.com",
  address: "深圳市南山区",
  cooperation: "fixed_quarter",
  baseFee: "60000",
  serviceFees: "SEO 服务费 60000 元",
  needs: "提升核心词自然排名与询盘转化",
  currency: "CNY",
  services: { seo: ["seo"] },
  ...overrides,
})

try {
  await loadAllocationFixture(db)

  await db.query(
    "insert into auth.users(id,email,raw_user_meta_data) values ($1,'admin@example.com',$2)",
    [admin, json({ full_name: "管理员", phone: "12345678" })],
  )
  await db.exec("insert into public.teams(id,name) values (9101,'演示团队')")
  await db.query(
    "update public.profiles set status='active',team_id=9101,role_id=(select id from public.roles where name='Admin') where id=$1",
    [admin],
  )
  const departments = Object.fromEntries(
    (await db.query("select feishu_department_id,id from public.ops_departments")).rows.map(r => [r.feishu_department_id, r.id]),
  )

  // 1. Permission boundary: anon & authenticated MUST be rejected with 42501, empty db returns emptyConfirmed=true.
  await assert.rejects(
    () => asRole("anon", () => scalar("select public.rpc_iseo_seo_contracts() as value")),
    err => err.code === "42501",
    "anon must not execute rpc_iseo_seo_contracts",
  )
  await assert.rejects(
    () => asRole("authenticated", () => scalar("select public.rpc_iseo_seo_contracts() as value"), admin),
    err => err.code === "42501",
    "authenticated must not execute rpc_iseo_seo_contracts",
  )

  const emptyRes = await callRpc()
  assert.equal(emptyRes.total, 0)
  assert.deepEqual(emptyRes.items, [])
  assert.equal(emptyRes.hasMore, false)
  assert.equal(emptyRes.emptyConfirmed, true)

  // Seed leads across all contract kinds and edge cases.
  const insertLead = (id, name, extra = {}) =>
    db.query(
      `insert into public.leads(
        id, team_id, owner_id, created_by, name, stage, status, close_result,
        is_deleted, parent_lead_id, contract_kind, renewed_from_lead_id, website, updated_at
      ) values ($1,9101,$2,$2,$3,'Won',$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id,
        admin,
        name,
        extra.status ?? "closed",
        extra.closeResult ?? "won",
        extra.isDeleted ?? false,
        extra.parentLeadId ?? null,
        extra.contractKind ?? null,
        extra.renewedFromLeadId ?? null,
        extra.website ?? null,
        extra.updatedAt ?? "2026-12-01T08:00:00Z",
      ],
    )

  await insertLead(seoInitial, "纯SEO首签客户", { updatedAt: "2026-12-01T08:00:00Z" })
  await insertLead(seoBundled, "打包SEO建站客户", { updatedAt: "2026-12-02T08:00:00Z" })
  await insertLead(seoRenewal, "纯SEO首签客户 · 续约 1", {
    parentLeadId: seoInitial,
    contractKind: "renewal",
    renewedFromLeadId: seoInitial,
    updatedAt: "2026-12-05T08:00:00Z",
  })
  await insertLead(seoAddon, "纯SEO首签客户 · 追加合同 1", {
    parentLeadId: seoInitial,
    contractKind: null,
    updatedAt: "2026-12-04T08:00:00Z",
  })
  await insertLead(semOnly, "纯SEM客户", { updatedAt: "2026-12-03T08:00:00Z" })
  await insertLead(nonSeo, "纯Google广告客户", { updatedAt: "2026-12-03T08:00:00Z" })
  await insertLead(deletedSeo, "已软删SEO客户", { isDeleted: true, updatedAt: "2026-12-06T08:00:00Z" })
  await insertLead(legacyEndLead, "旧合同到期日回退客户", { updatedAt: "2026-12-01T10:00:00Z" })
  await insertLead(legacyDeptLead, "旧分配SEO部门回退客户", { website: "https://legacy-dept.example.com", updatedAt: "2026-12-01T11:00:00Z" })

  const insertSubmission = (leadId, submitted, extra = {}) =>
    db.query(
      `insert into public.deal_contract_submissions(
        lead_id, draft, submitted, submitted_attachments, submitted_at, finance, finance_confirmed_at, updated_at
      ) values ($1,$2,$2,$3,$4,$5,$6,$7)`,
      [
        leadId,
        json(submitted),
        json(extra.attachments ?? []),
        extra.submittedAt ?? "2026-12-01T08:00:00Z",
        json(extra.finance ?? {}),
        extra.financeConfirmedAt ?? null,
        extra.updatedAt ?? "2026-12-01T08:00:00Z",
      ],
    )

  // Initial pure SEO deal with bonusTerms containing HTML tags (must be stripped) + tabular tabs (must be preserved).
  await insertSubmission(
    seoInitial,
    baseForm({
      contractNumber: "IW-SEO-2026-001",
      mainlandCompanyName: "深圳星辰智造有限公司",
      hongKongCompanyName: "StarTech HK Limited",
      shortName: "星辰智造",
      website: "https://startech.example.com",
      cooperation: "base_bonus",
      baseFee: "60000",
      bonusAmount: "15000",
      bonusTerms: "<b>自然流量</b>\t达到目标\n10000\t奖励15000",
      bonusTermsHtml: "<table><tr><td>DO NOT LEAK HTML</td></tr></table>",
      services: { seo: ["seo"] },
    }),
    {
      attachments: [{ name: "星辰SEO合同.pdf", path: `${seoInitial}/contract-1.pdf`, secretInternal: "ignore" }],
      finance: {
        contractNumber: "FIN-SEO-2026-001",
        legalName: "深圳星辰智造有限公司",
        receivedOn: "2026-12-02",
        receivedAmount: "60000.00",
        currency: "CNY",
      },
      financeConfirmedAt: "2026-12-02T09:00:00Z",
      updatedAt: "2026-12-02T09:00:00Z",
    },
  )

  // Bundled SEO + website([]) deal (website: [] must set isBundled=true!)
  await insertSubmission(
    seoBundled,
    baseForm({
      contractNumber: "IW-BUNDLE-002",
      mainlandCompanyName: "广州打包科技有限公司",
      hongKongCompanyName: "暂无",
      website: "https://bundle.example.com",
      currency: "USD",
      baseFee: "12000",
      serviceEndsOn: "",
      services: { seo: ["seo"], website: [] },
    }),
    { updatedAt: "2026-12-02T12:00:00Z" },
  )
  // Renewal record for bundled deal sets override expectedRenewalDate
  await db.query(
    `insert into public.crm_renewal_records(
      lead_id, expected_renewal_date, renewal_status, sales_note, contract_followup, updated_at
    ) values ($1, '2027-06-30', 'following', '客户意向良好', '已发报价', '2026-12-08T09:00:00Z')`,
    [seoBundled],
  )

  // Renewal of seoInitial with finance confirmation -> should auto-mark seoInitial renewalStatus = 'renewed'
  await insertSubmission(
    seoRenewal,
    baseForm({
      contractNumber: "IW-SEO-2027-R1",
      mainlandCompanyName: "深圳星辰智造有限公司",
      hongKongCompanyName: "StarTech HK Limited",
      serviceStartsOn: "2027-06-01",
      serviceEndsOn: "2027-11-30",
      baseFee: "65000",
      services: { seo: ["seo"] },
    }),
    {
      finance: {
        receivedOn: "2026-12-05",
        receivedAmount: "65000",
        currency: "CNY",
      },
      financeConfirmedAt: "2026-12-05T10:00:00Z",
      updatedAt: "2026-12-05T10:00:00Z",
    },
  )

  // Addon deal under seoInitial
  await insertSubmission(
    seoAddon,
    baseForm({
      contractNumber: "IW-SEO-2026-ADD1",
      mainlandCompanyName: "深圳星辰智造有限公司",
      hongKongCompanyName: "StarTech HK Limited",
      baseFee: "20000",
      services: { seo: ["seo"], creative: [] },
    }),
    { updatedAt: "2026-12-04T10:00:00Z" },
  )

  // Pure SEM deal — EVEN WHEN allocated to SEO营销部, must be excluded if includeSem=false and included if includeSem=true!
  await insertSubmission(
    semOnly,
    baseForm({
      contractNumber: "IW-SEM-001",
      mainlandCompanyName: "纯SEM科技",
      hongKongCompanyName: "暂无",
      services: { seo: ["sem"] },
    }),
    { updatedAt: "2026-12-03T10:00:00Z" },
  )
  const semAssignId = await scalar(
    "insert into crm_allocation.assignments(lead_id, submitted_at, confirmed_by, confirmed_at) values ($1,'2026-12-03T10:00:00Z',$2,'2026-12-03T11:00:00Z') returning id as value",
    [semOnly, admin],
  )
  await db.query(
    "insert into crm_allocation.handoffs(assignment_id, department_id, service_ids, active) values ($1,$2,$3,true)",
    [semAssignId, departments["test-seo"], ["seo/sem"]],
  )

  // Non-SEO performance deal
  await insertSubmission(
    nonSeo,
    baseForm({
      contractNumber: "IW-PERF-001",
      mainlandCompanyName: "纯Google客户",
      hongKongCompanyName: "暂无",
      services: { performance: ["google"] },
    }),
    { updatedAt: "2026-12-03T10:00:00Z" },
  )

  // Soft-deleted SEO deal (must NEVER appear)
  await insertSubmission(
    deletedSeo,
    baseForm({
      contractNumber: "IW-DEL-001",
      mainlandCompanyName: "已删除客户",
      services: { seo: ["seo"] },
    }),
    { updatedAt: "2026-12-06T10:00:00Z" },
  )

  // Legacy end_date fallback deal (no serviceEndsOn, no renewal override -> reads public.contracts.end_date)
  await insertSubmission(
    legacyEndLead,
    baseForm({
      contractNumber: "IW-LEGACY-END-001",
      mainlandCompanyName: "旧合同到期日公司",
      hongKongCompanyName: "暂无",
      serviceEndsOn: "",
      services: { seo: ["seo"] },
    }),
    { updatedAt: "2026-12-01T10:00:00Z" },
  )
  await db.query(
    `insert into public.contracts(lead_id, contract_number, amount, currency, signed_at, start_date, end_date, created_by, updated_at)
     values ($1,'IW-LEGACY-END-001',50000,'CNY','2026-11-10T00:00:00Z','2026-12-01','2027-08-31',$2,'2026-12-01T10:30:00Z')`,
    [legacyEndLead, admin],
  )

  // Legacy department fallback deal (no services.seo, assigned to SEO营销部 via public.lead_project_assignments)
  await insertSubmission(
    legacyDeptLead,
    baseForm({
      contractNumber: "IW-LEGACY-DEPT-001",
      mainlandCompanyName: "旧部门归属公司",
      hongKongCompanyName: "暂无",
      website: "",
      services: {},
    }),
    { updatedAt: "2026-12-01T11:00:00Z" },
  )
  await db.query(
    `insert into public.lead_project_assignments(lead_id, department_id, project_manager_id, assigned_by, assigned_at, updated_at)
     values ($1,$2,$3,$3,'2026-12-01T11:30:00Z','2026-12-01T11:30:00Z')`,
    [legacyDeptLead, departments["test-seo"], admin],
  )

  // History deals: one in published batch, one in unpublished batch (must be excluded!)
  await db.exec(
    `insert into public.deal_history_batches(id, source_sha, expected_count, published_at) values
      ('batch-pub', repeat('a', 64), 1, '2026-11-18T00:00:00Z'),
      ('batch-draft', repeat('b', 64), 1, null)`,
  )
  const raw44 = (company, contractNo = "") => {
    const arr = Array(44).fill("")
    arr[0] = "2026"
    arr[1] = "2026-10-15"
    arr[7] = company
    arr[8] = contractNo
    return arr
  }
  const type44 = Array(44).fill("text")
  await db.query(
    `insert into public.deal_history_records(id, batch_id, source_row, owner_id, raw_values, source_types, updated_at) values
      ($1,'batch-pub',1,$3,$4,$5,'2026-12-03T12:00:00Z'),
      ($2,'batch-draft',1,$3,$6,$5,'2026-12-03T12:00:00Z')`,
    [historySeo, historyUnpublished, admin, json(raw44("历史SEO客户", "HIST-SEO-001")), json(type44), json(raw44("未发布历史SEO客户", "HIST-DRAFT-001"))],
  )
  await db.query(
    `insert into crm_allocation.history_submissions(history_id, data, attachments, finance, submitted_at, submitted_by) values
      ($1,$3,$4,$5,'2026-12-03T12:00:00Z',$6),
      ($2,$3,$4,$5,'2026-12-03T12:00:00Z',$6)`,
    [
      historySeo,
      historyUnpublished,
      json(baseForm({ contractNumber: "", companyName: "历史SEO客户", mainlandCompanyName: "", hongKongCompanyName: "", services: { seo: ["seo"] } })),
      json([{ name: "历史合同.pdf", path: "history/1.pdf" }]),
      json({ legalName: "历史SEO主体", receivedOn: "2026-10-20", receivedAmount: "45000" }),
      admin,
    ],
  )

  // Active handoff for seoInitial
  const initAssignId = await scalar(
    "insert into crm_allocation.assignments(lead_id, submitted_at, confirmed_by, confirmed_at) values ($1,'2026-12-01T08:00:00Z',$2,'2026-12-01T09:00:00Z') returning id as value",
    [seoInitial, admin],
  )
  await db.query(
    "insert into crm_allocation.handoffs(assignment_id, department_id, service_ids, active) values ($1,$2,$3,true)",
    [initAssignId, departments["test-seo"], ["seo/seo"]],
  )

  // 2. Default pull (includeHistory=true, includeSem=false):
  // Expected 7 deals: seoInitial, seoBundled, seoRenewal, seoAddon, legacyEndLead, legacyDeptLead, historySeo.
  // Excluded: semOnly, nonSeo, deletedSeo, historyUnpublished.
  const full = await callRpc()
  assert.equal(full.total, 7, `expected 7 deals, got ${full.total}`)
  assert.equal(full.items.length, 7)
  assert.equal(full.hasMore, false)
  assert.equal(full.emptyConfirmed, false)

  const byId = Object.fromEntries(full.items.map(item => [item.dealId, item]))
  assert.ok(!byId[semOnly], "pure SEM must be excluded when include_sem=false")
  assert.ok(!byId[nonSeo], "non-SEO deal must be excluded")
  assert.ok(!byId[deletedSeo], "soft-deleted deal must be excluded")
  assert.ok(!byId[historyUnpublished], "unpublished history batch must be excluded")

  // Verify seoInitial details
  const initItem = byId[seoInitial]
  assert.equal(initItem.source, "lead")
  assert.equal(initItem.contractKind, "initial")
  assert.equal(initItem.contractNumber, "FIN-SEO-2026-001")
  assert.equal(initItem.isBundled, false)
  assert.equal(initItem.allocationStatus, "finance_confirmed")
  assert.equal(initItem.endDateSource, "contract")
  assert.equal(initItem.serviceEndsOn, "2027-05-31")
  assert.equal(initItem.bonusTerms, "自然流量\t达到目标\n10000\t奖励15000")
  assert.ok(!("bonusTermsHtml" in initItem), "bonusTermsHtml must never be exported")
  assert.equal(initItem.renewal.renewalStatus, "renewed", "confirmed child renewal auto-closes parent renewalStatus")
  assert.deepEqual(initItem.attachments, [{ name: "星辰SEO合同.pdf", path: `${seoInitial}/contract-1.pdf` }])
  assert.equal(initItem.departments.length, 1)
  assert.equal(initItem.departments[0].name, "SEO营销部")

  // Verify bundled + renewal override
  const bundledItem = byId[seoBundled]
  assert.equal(bundledItem.isBundled, true, "website:[] must mark isBundled=true")
  assert.equal(bundledItem.serviceEndsOn, "2027-06-30")
  assert.equal(bundledItem.endDateSource, "renewal_override")
  assert.equal(bundledItem.renewal.expectedRenewalDate, "2027-06-30")
  assert.equal(bundledItem.renewal.renewalStatus, "following")
  assert.equal(bundledItem.renewal.salesNote, "客户意向良好")
  assert.equal(bundledItem.allocationStatus, "submitted")

  // Verify renewal & addon linkages
  assert.equal(byId[seoRenewal].contractKind, "renewal")
  assert.equal(byId[seoRenewal].parentDealId, seoInitial)
  assert.equal(byId[seoRenewal].renewedFromDealId, seoInitial)
  assert.equal(byId[seoAddon].contractKind, "addon")
  assert.equal(byId[seoAddon].parentDealId, seoInitial)
  assert.equal(byId[seoAddon].isBundled, true)

  // Verify legacy fallbacks
  assert.equal(byId[legacyEndLead].serviceEndsOn, "2027-08-31")
  assert.equal(byId[legacyEndLead].endDateSource, "legacy_contract")
  assert.equal(byId[legacyDeptLead].allocationStatus, "allocated")
  assert.equal(byId[legacyDeptLead].isBundled, false)
  assert.equal(byId[legacyDeptLead].website, "https://legacy-dept.example.com")
  assert.equal(byId[legacyDeptLead].departments[0].name, "SEO营销部")

  // Verify history deal
  const histItem = byId[historySeo]
  assert.equal(histItem.source, "history")
  assert.equal(histItem.contractNumber, "HIST-SEO-001")
  assert.equal(histItem.allocationStatus, "finance_confirmed")
  assert.equal(histItem.finance.receivedAmount, "45000")

  // 3. includeSem=true includes semOnly (total = 8)
  const withSem = await callRpc({ includeSem: true })
  assert.equal(withSem.total, 8)
  const semItem = withSem.items.find(x => x.dealId === semOnly)
  assert.ok(semItem, "pure SEM must be included when include_sem=true")
  assert.equal(semItem.isBundled, true)

  // 4. includeHistory=false excludes historySeo (total = 6)
  const noHist = await callRpc({ includeHistory: false })
  assert.equal(noHist.total, 6)
  assert.ok(!noHist.items.some(x => x.source === "history"))

  // 5. Incremental updatedSince detects renewal record update on seoBundled (clock-independent)
  await db.query(
    "update public.crm_renewal_records set sales_note = '客户确认续约', updated_at = now() + interval '2 hours' where lead_id = $1",
    [seoBundled],
  )
  const cursor = await scalar("select (now() + interval '1 hour') as value")
  const inc = await callRpc({ updatedSince: cursor })
  assert.equal(inc.total, 1)
  assert.equal(inc.items[0].dealId, seoBundled)
  assert.equal(inc.items[0].renewal.salesNote, "客户确认续约")
  assert.equal(inc.emptyConfirmed, false)

  // 6. Pagination stability (limit=3 across 7 rows -> 3, 3, 1, zero duplicates)
  const seen = []
  let offset = 0
  while (true) {
    const page = await callRpc({ limit: 3, offset })
    assert.equal(page.total, 7)
    seen.push(...page.items.map(x => `${x.source}:${x.dealId}`))
    if (!page.hasMore) break
    offset += page.items.length
  }
  assert.equal(seen.length, 7)
  assert.equal(new Set(seen).size, 7)

  // Optional JSON dump for cross-repo compatibility test
  if (process.env.CRM_DUMP_JSON === "1") {
    console.log("__ISEO_JSON_START__" + JSON.stringify(full) + "__ISEO_JSON_END__")
  } else {
    console.log("Passed iSEO readonly SEO contracts RPC permission, filter, fallback, watermark and pagination checks.")
  }
} finally {
  await db.close()
}
