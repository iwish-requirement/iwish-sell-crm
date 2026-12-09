import assert from "node:assert/strict"
import test from "node:test"
import {
  buildAllocationDashboardStats,
  buildAllocationSalesMatrix,
  collectAllocationMonths,
  extractContractMonth,
  extractContractQuarter,
  filterAndSortAllocationRows,
  parseAllocationAmount,
} from "../../lib/services/allocation-analytics.ts"

const sampleRows = [
  {
    source: "lead",
    id: "l-1",
    company: "星河科技",
    salesperson: "Lisa",
    submitted_at: "2026-10-12T08:00:00Z",
    assignedAt: "2026-10-12T08:00:00Z",
    revision: 1,
    services: { performance: ["google"] },
    legacy_department: null,
    signed_on: "2026-10-10",
    contract_number: "IW-2026-001",
    base_fee: "30,000",
    currency: "CNY",
    received_amount: "30000",
    received_currency: "CNY",
    handoffs: [
      {
        id: "h-1",
        departmentId: "dept-1",
        departmentName: "运营一部",
        services: ["performance/google"],
        delivery: "received",
        workOrderId: "wo-1",
        staffing: { projectLead: { id: "u1", name: "王经理" }, staffing: [] },
      },
      {
        id: "h-2",
        departmentId: "dept-seo",
        departmentName: "SEO部",
        services: ["seo/seo"],
        delivery: "received",
        workOrderId: "wo-2",
        staffing: null,
      },
    ],
  },
  {
    source: "lead",
    id: "l-2",
    company: "晨光品牌",
    salesperson: "张乐",
    submitted_at: "2026-11-05T08:00:00Z",
    assignedAt: undefined,
    revision: 0,
    services: { performance: ["meta"] },
    legacy_department: null,
    signed_on: "2026-11-01",
    contract_number: "IW-2026-002",
    base_fee: "12000",
    currency: "USD",
    received_amount: null,
    received_currency: null,
    handoffs: [],
  },
  {
    source: "history",
    id: "h-3",
    company: "阿尔法贸易",
    salesperson: "Ada",
    submitted_at: "2026-11-02T08:00:00Z",
    assignedAt: "2026-11-02T08:00:00Z",
    revision: 1,
    services: { website: [] },
    legacy_department: null,
    signed_on: null,
    contract_number: null,
    base_fee: "",
    currency: "CNY",
    received_amount: null,
    received_currency: null,
    handoffs: [
      {
        id: "h-3",
        departmentId: "dept-1",
        departmentName: "运营一部",
        services: ["website"],
        delivery: "failed",
        workOrderId: null,
        staffing: null,
      },
    ],
  },
]

test("parses amounts without fabricating zeros for missing values", () => {
  assert.equal(parseAllocationAmount("30,000.50"), 30000.5)
  assert.equal(parseAllocationAmount("0"), 0)
  assert.equal(parseAllocationAmount(""), null)
  assert.equal(parseAllocationAmount(null), null)
  assert.equal(parseAllocationAmount("待确认"), null)
  assert.equal(extractContractMonth("2026/10/5"), "2026-10")
  assert.equal(extractContractMonth(null), null)
})

test("filters by contract month and receiving department and sorts with nulls last", () => {
  assert.deepEqual(collectAllocationMonths(sampleRows), {
    months: ["2026-11", "2026-10"],
    hasMissing: true,
  })

  const octOnly = filterAndSortAllocationRows(sampleRows, {
    search: "",
    month: "2026-10",
    departmentId: "all",
    status: "all",
    sortField: "signed_on",
    sortDirection: "desc",
  })
  assert.deepEqual(octOnly.map(r => r.id), ["l-1"])

  const deptOne = filterAndSortAllocationRows(sampleRows, {
    search: "",
    month: "all",
    departmentId: "dept-1",
    status: "all",
    sortField: "signed_on",
    sortDirection: "desc",
  })
  assert.deepEqual(deptOne.map(r => r.id), ["l-1", "h-3"])

  const byAmountAsc = filterAndSortAllocationRows(sampleRows, {
    search: "",
    month: "all",
    departmentId: "all",
    status: "all",
    sortField: "base_fee",
    sortDirection: "asc",
  })
  // Empty base_fee stays last even in ascending order
  assert.deepEqual(byAmountAsc.map(r => r.id), ["l-2", "l-1", "h-3"])
})

test("aggregates dashboard totals by currency, department, and contract month", () => {
  const stats = buildAllocationDashboardStats(sampleRows)
  assert.equal(stats.total, 3)
  assert.equal(stats.pendingAllocation, 1)
  assert.equal(stats.staffingConfirmed, 1)
  assert.equal(stats.deliveryIssue, 1)
  assert.equal(stats.missingSignedDateCount, 1)
  assert.equal(stats.missingBaseFeeCount, 1)

  const cny = stats.currencyTotals.find(c => c.currency === "CNY")
  const usd = stats.currencyTotals.find(c => c.currency === "USD")
  assert.equal(cny?.baseFeeTotal, 30000)
  assert.equal(cny?.receivedTotal, 30000)
  assert.equal(usd?.baseFeeTotal, 12000)
  assert.equal(usd?.receivedCount, 0)

  const dept1 = stats.departmentStats.find(d => d.departmentId === "dept-1")
  assert.equal(dept1?.dealCount, 2)
  assert.equal(dept1?.confirmedCount, 1)
  assert.deepEqual(stats.monthlyTrends.map(m => m.month), ["2026-10", "2026-11"])
})

test("builds quarter/month x salesperson matrix with USD->CNY conversion and company totals", () => {
  assert.equal(extractContractQuarter("2026-10-10"), "2026-Q4")
  assert.equal(extractContractQuarter("2026-03-31"), "2026-Q1")
  assert.equal(extractContractQuarter(null), null)

  const qMatrix = buildAllocationSalesMatrix(sampleRows, { granularity: "quarter", usdToCnyRate: 7 })
  assert.deepEqual(qMatrix.periods.map(p => p.periodKey), ["2026-Q4", "__missing__"])
  const q4 = qMatrix.periods[0]
  assert.equal(q4.periodLabel, "2026 Q4季度")
  assert.equal(q4.salesRows.length, 2)
  assert.equal(q4.totalRow.totalContracts, 2)
  assert.equal(q4.totalRow.assignedCount, 1)
  // 30,000 CNY + 12,000 USD * 7 = 114,000 CNY
  assert.equal(q4.totalRow.baseFeeCnyEquivalent, 114000)
  assert.equal(q4.totalRow.receivedCnyEquivalent, 30000)

  const mMatrix = buildAllocationSalesMatrix(sampleRows, { granularity: "month", year: "2026", usdToCnyRate: 7 })
  assert.deepEqual(mMatrix.periods.map(p => p.periodKey), ["2026-11", "2026-10"])
  assert.equal(mMatrix.periods[0].periodLabel, "2026.11月")
  assert.equal(mMatrix.periods[0].salesRows[0].salespersonLabel, "张乐")
  assert.equal(mMatrix.periods[0].salesRows[0].baseFeeCnyEquivalent, 84000)

  const filteredBySales = filterAndSortAllocationRows(sampleRows, {
    search: "",
    month: "all",
    quarter: "2026-Q4",
    departmentId: "all",
    salesperson: "张乐",
    status: "all",
    sortField: "signed_on",
    sortDirection: "desc",
  })
  assert.deepEqual(filteredBySales.map(r => r.id), ["l-2"])
})
