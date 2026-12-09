import type { AllocationRow } from "./department-allocation"

export type AllocationStatusKey =
  | "pending_allocation"
  | "awaiting_ops"
  | "ops_received"
  | "staffing_confirmed"
  | "delivery_issue"

export type AllocationSortField = "signed_on" | "submitted_at" | "base_fee" | "company" | "status"
export type AllocationSortDirection = "asc" | "desc"

export type AllocationFilterState = {
  search: string
  month: string // "all" | "__missing__" | "YYYY-MM"
  quarter?: string // "all" | "__missing__" | "YYYY-Q1".."YYYY-Q4"
  departmentId: string // "all" | "__unassigned__" | department uuid
  salesperson?: string // "all" | "__unassigned__" | salesperson name
  status: "all" | AllocationStatusKey
  sortField: AllocationSortField
  sortDirection: AllocationSortDirection
}

export type AllocationMatrixGranularity = "quarter" | "month"

export type AllocationSalesMatrixRow = {
  salespersonKey: string
  salespersonLabel: string
  isTotalRow: boolean
  totalContracts: number
  assignedCount: number
  pendingCount: number
  confirmedCount: number
  deliveryIssueCount: number
  assignedRate: number | null
  confirmedRate: number | null
  baseFeeCnyEquivalent: number | null
  baseFeeRawCny: number
  baseFeeRawUsd: number
  receivedCnyEquivalent: number | null
  receivedRawCny: number
  receivedRawUsd: number
  receivedRate: number | null
  departmentNames: string[]
}

export type AllocationSalesMatrixPeriod = {
  periodKey: string
  periodLabel: string
  salesRows: AllocationSalesMatrixRow[]
  totalRow: AllocationSalesMatrixRow
}

export type AllocationSalesMatrix = {
  granularity: AllocationMatrixGranularity
  usdToCnyRate: number
  periods: AllocationSalesMatrixPeriod[]
  grandTotal: AllocationSalesMatrixRow
}

export type AllocationDeptPeriodBucket = {
  periodKey: string
  periodLabel: string
  google: number
  facebook: number
  other: number
  total: number
}

export type AllocationDeptPeriodRow = {
  departmentId: string
  departmentName: string
  annualUniqueCustomers: number
  buckets: AllocationDeptPeriodBucket[]
}

export type AllocationDeptPeriodMatrix = {
  year: string
  granularity: AllocationMatrixGranularity
  periods: { periodKey: string; periodLabel: string }[]
  rows: AllocationDeptPeriodRow[]
  totals: {
    annualUniqueCustomers: number
    buckets: AllocationDeptPeriodBucket[]
  }
}

export type CurrencyAmountSummary = {
  currency: string
  baseFeeTotal: number
  baseFeeCount: number
  receivedTotal: number
  receivedCount: number
}

export type AllocationDepartmentStat = {
  departmentId: string
  departmentName: string
  dealCount: number
  confirmedCount: number
  cnyBaseFee: number
  usdBaseFee: number
  cnyReceived: number
  usdReceived: number
}

export type AllocationMonthlyTrend = {
  month: string
  dealCount: number
  assignedCount: number
  confirmedCount: number
  cnyBaseFee: number
  usdBaseFee: number
  cnyReceived: number
  usdReceived: number
}

export type AllocationDashboardStats = {
  total: number
  pendingAllocation: number
  awaitingOps: number
  opsReceived: number
  staffingConfirmed: number
  deliveryIssue: number
  missingSignedDateCount: number
  missingBaseFeeCount: number
  currencyTotals: CurrencyAmountSummary[]
  departmentStats: AllocationDepartmentStat[]
  monthlyTrends: AllocationMonthlyTrend[]
}

export const ALLOCATION_STATUS_LABELS: Record<AllocationStatusKey, string> = {
  pending_allocation: "待分配部门",
  awaiting_ops: "待运营收单",
  ops_received: "运营已收单",
  staffing_confirmed: "人员已确认",
  delivery_issue: "送单异常",
}

const STATUS_SORT_ORDER: Record<AllocationStatusKey, number> = {
  pending_allocation: 1,
  delivery_issue: 2,
  awaiting_ops: 3,
  ops_received: 4,
  staffing_confirmed: 5,
}

export function parseAllocationAmount(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string") return null
  const normalized = value.replace(/[\s,¥￥$]/g, "").trim()
  if (!normalized || !/^-?\d+(?:\.\d+)?$/.test(normalized)) return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

export function normalizeAllocationDate(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

export function extractContractMonth(signedOn: string | null | undefined): string | null {
  const normalized = normalizeAllocationDate(signedOn)
  return normalized ? normalized.slice(0, 7) : null
}

export function extractContractQuarter(signedOn: string | null | undefined): string | null {
  const month = extractContractMonth(signedOn)
  if (!month) return null
  const year = month.slice(0, 4)
  const m = Number(month.slice(5, 7))
  if (!Number.isFinite(m) || m < 1 || m > 12) return null
  const quarter = Math.floor((m - 1) / 3) + 1
  return `${year}-Q${quarter}`
}

export function formatContractPeriodLabel(periodKey: string, granularity: AllocationMatrixGranularity): string {
  if (periodKey === "__missing__") return "未填合同时间"
  if (granularity === "quarter") {
    const match = periodKey.match(/^(\d{4})-Q([1-4])$/)
    if (match) return `${match[1]} Q${match[2]}季度`
    return periodKey
  }
  const match = periodKey.match(/^(\d{4})-(\d{2})$/)
  if (match) return `${match[1]}.${Number(match[2])}月`
  return periodKey
}

export function collectAllocationYears(rows: AllocationRow[]): string[] {
  const years = new Set<string>()
  for (const row of rows) {
    const month = extractContractMonth(row.signed_on)
    if (month) years.add(month.slice(0, 4))
  }
  return Array.from(years).sort((a, b) => b.localeCompare(a))
}

export function collectAllocationSalespersons(rows: AllocationRow[]): { names: string[]; hasUnassigned: boolean } {
  const set = new Set<string>()
  let hasUnassigned = false
  for (const row of rows) {
    const name = row.salesperson?.trim()
    if (name) set.add(name)
    else hasUnassigned = true
  }
  return {
    names: Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN")),
    hasUnassigned,
  }
}

export function normalizeCurrency(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim().toUpperCase()
  return trimmed || "UNSPECIFIED"
}

export function isRowAssigned(row: AllocationRow): boolean {
  return row.handoffs.length > 0 && row.assignedAt === row.submitted_at
}

export function getAllocationStatusKey(row: AllocationRow): AllocationStatusKey {
  if (!isRowAssigned(row)) return "pending_allocation"
  if (row.handoffs.some(h => h.delivery === "failed" || h.delivery === "retrying")) return "delivery_issue"
  if (row.handoffs.length > 0 && row.handoffs.every(h => Boolean(h.staffing))) return "staffing_confirmed"
  if (row.handoffs.some(h => Boolean(h.staffing))) return "staffing_confirmed"
  if (row.handoffs.every(h => Boolean(h.workOrderId))) return "ops_received"
  return "awaiting_ops"
}

export function getRowDepartmentNames(row: AllocationRow): { id: string; name: string }[] {
  const seen = new Map<string, string>()
  for (const handoff of row.handoffs) {
    if (handoff.departmentId && !seen.has(handoff.departmentId)) {
      seen.set(handoff.departmentId, handoff.departmentName)
    }
  }
  return Array.from(seen.entries()).map(([id, name]) => ({ id, name }))
}

export function collectAllocationMonths(rows: AllocationRow[]): { months: string[]; hasMissing: boolean } {
  const monthSet = new Set<string>()
  let hasMissing = false
  for (const row of rows) {
    const month = extractContractMonth(row.signed_on)
    if (month) monthSet.add(month)
    else hasMissing = true
  }
  return {
    months: Array.from(monthSet).sort((a, b) => b.localeCompare(a)),
    hasMissing,
  }
}

export function collectAllocationDepartmentOptions(
  rows: AllocationRow[],
  workspaceDepartments: { id: string; name: string }[],
): { id: string; name: string }[] {
  const map = new Map<string, string>()
  for (const dept of workspaceDepartments) {
    if (dept.id && !map.has(dept.id)) map.set(dept.id, dept.name)
  }
  for (const row of rows) {
    for (const handoff of row.handoffs) {
      if (handoff.departmentId && !map.has(handoff.departmentId)) {
        map.set(handoff.departmentId, handoff.departmentName)
      }
    }
  }
  return Array.from(map.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
}

export function filterAndSortAllocationRows(
  rows: AllocationRow[],
  filter: AllocationFilterState,
): AllocationRow[] {
  const query = filter.search.trim().toLowerCase()

  const filtered = rows.filter(row => {
    if (query) {
      const deptNames = row.handoffs.map(h => h.departmentName)
      const candidates = [
        row.company,
        row.mainlandCompanyName,
        row.hongKongCompanyName,
        row.salesperson,
        row.contract_number,
        row.legacy_department,
        ...deptNames,
      ]
      if (!candidates.some(value => value?.toLowerCase().includes(query))) return false
    }

    if (filter.month !== "all") {
      const month = extractContractMonth(row.signed_on)
      if (filter.month === "__missing__") {
        if (month !== null) return false
      } else if (month !== filter.month) {
        return false
      }
    }

    if (filter.quarter && filter.quarter !== "all") {
      const quarter = extractContractQuarter(row.signed_on)
      if (filter.quarter === "__missing__") {
        if (quarter !== null) return false
      } else if (quarter !== filter.quarter) {
        return false
      }
    }

    if (filter.departmentId !== "all") {
      const assigned = isRowAssigned(row)
      if (filter.departmentId === "__unassigned__") {
        if (assigned && row.handoffs.length > 0) return false
      } else if (!row.handoffs.some(h => h.departmentId === filter.departmentId)) {
        return false
      }
    }

    if (filter.salesperson && filter.salesperson !== "all") {
      const salesName = row.salesperson?.trim() || ""
      if (filter.salesperson === "__unassigned__") {
        if (salesName !== "") return false
      } else if (salesName !== filter.salesperson) {
        return false
      }
    }

    if (filter.status !== "all") {
      if (getAllocationStatusKey(row) !== filter.status) return false
    }

    return true
  })

  const dir = filter.sortDirection === "asc" ? 1 : -1

  return [...filtered].sort((a, b) => {
    let cmp = 0
    if (filter.sortField === "signed_on") {
      const da = normalizeAllocationDate(a.signed_on)
      const db = normalizeAllocationDate(b.signed_on)
      if (!da && !db) cmp = 0
      else if (!da) return 1
      else if (!db) return -1
      else cmp = da.localeCompare(db) * dir
    } else if (filter.sortField === "submitted_at") {
      const ta = a.submitted_at ? Date.parse(a.submitted_at) : NaN
      const tb = b.submitted_at ? Date.parse(b.submitted_at) : NaN
      const va = Number.isFinite(ta)
      const vb = Number.isFinite(tb)
      if (!va && !vb) cmp = 0
      else if (!va) return 1
      else if (!vb) return -1
      else cmp = (ta - tb) * dir
    } else if (filter.sortField === "base_fee") {
      const aa = parseAllocationAmount(a.base_fee)
      const ab = parseAllocationAmount(b.base_fee)
      if (aa === null && ab === null) cmp = 0
      else if (aa === null) return 1
      else if (ab === null) return -1
      else cmp = (aa - ab) * dir
    } else if (filter.sortField === "company") {
      cmp = (a.company || "").localeCompare(b.company || "", "zh-CN") * dir
    } else if (filter.sortField === "status") {
      cmp = (STATUS_SORT_ORDER[getAllocationStatusKey(a)] - STATUS_SORT_ORDER[getAllocationStatusKey(b)]) * dir
    }

    if (cmp !== 0) return cmp
    const ta = a.submitted_at ? Date.parse(a.submitted_at) : 0
    const tb = b.submitted_at ? Date.parse(b.submitted_at) : 0
    if (ta !== tb) return tb - ta
    return a.id.localeCompare(b.id)
  })
}

export function buildAllocationDashboardStats(rows: AllocationRow[]): AllocationDashboardStats {
  let pendingAllocation = 0
  let awaitingOps = 0
  let opsReceived = 0
  let staffingConfirmed = 0
  let deliveryIssue = 0
  let missingSignedDateCount = 0
  let missingBaseFeeCount = 0

  const currencyMap = new Map<string, CurrencyAmountSummary>()
  const deptMap = new Map<string, AllocationDepartmentStat>()
  const monthMap = new Map<string, AllocationMonthlyTrend>()

  const getOrCreateCurrency = (currency: string): CurrencyAmountSummary => {
    let entry = currencyMap.get(currency)
    if (!entry) {
      entry = { currency, baseFeeTotal: 0, baseFeeCount: 0, receivedTotal: 0, receivedCount: 0 }
      currencyMap.set(currency, entry)
    }
    return entry
  }

  for (const row of rows) {
    const status = getAllocationStatusKey(row)
    if (status === "pending_allocation") pendingAllocation += 1
    else if (status === "awaiting_ops") awaitingOps += 1
    else if (status === "ops_received") opsReceived += 1
    else if (status === "staffing_confirmed") staffingConfirmed += 1
    else if (status === "delivery_issue") deliveryIssue += 1

    const baseFee = parseAllocationAmount(row.base_fee)
    const baseCurrency = normalizeCurrency(row.currency)
    if (baseFee !== null) {
      const bucket = getOrCreateCurrency(baseCurrency)
      bucket.baseFeeTotal += baseFee
      bucket.baseFeeCount += 1
    } else {
      missingBaseFeeCount += 1
    }

    const receivedAmount = parseAllocationAmount(row.received_amount)
    const receivedCurrency = normalizeCurrency(row.received_currency || row.currency)
    if (receivedAmount !== null) {
      const bucket = getOrCreateCurrency(receivedCurrency)
      bucket.receivedTotal += receivedAmount
      bucket.receivedCount += 1
    }

    const seenDepts = new Set<string>()
    for (const handoff of row.handoffs) {
      if (!handoff.departmentId || seenDepts.has(handoff.departmentId)) continue
      seenDepts.add(handoff.departmentId)
      let stat = deptMap.get(handoff.departmentId)
      if (!stat) {
        stat = {
          departmentId: handoff.departmentId,
          departmentName: handoff.departmentName,
          dealCount: 0,
          confirmedCount: 0,
          cnyBaseFee: 0,
          usdBaseFee: 0,
          cnyReceived: 0,
          usdReceived: 0,
        }
        deptMap.set(handoff.departmentId, stat)
      }
      stat.dealCount += 1
      if (handoff.staffing) stat.confirmedCount += 1
      if (baseFee !== null) {
        if (baseCurrency === "CNY") stat.cnyBaseFee += baseFee
        else if (baseCurrency === "USD") stat.usdBaseFee += baseFee
      }
      if (receivedAmount !== null) {
        if (receivedCurrency === "CNY") stat.cnyReceived += receivedAmount
        else if (receivedCurrency === "USD") stat.usdReceived += receivedAmount
      }
    }

    const month = extractContractMonth(row.signed_on)
    if (!month) {
      missingSignedDateCount += 1
    } else {
      let trend = monthMap.get(month)
      if (!trend) {
        trend = {
          month,
          dealCount: 0,
          assignedCount: 0,
          confirmedCount: 0,
          cnyBaseFee: 0,
          usdBaseFee: 0,
          cnyReceived: 0,
          usdReceived: 0,
        }
        monthMap.set(month, trend)
      }
      trend.dealCount += 1
      if (isRowAssigned(row)) trend.assignedCount += 1
      if (status === "staffing_confirmed") trend.confirmedCount += 1
      if (baseFee !== null) {
        if (baseCurrency === "CNY") trend.cnyBaseFee += baseFee
        else if (baseCurrency === "USD") trend.usdBaseFee += baseFee
      }
      if (receivedAmount !== null) {
        if (receivedCurrency === "CNY") trend.cnyReceived += receivedAmount
        else if (receivedCurrency === "USD") trend.usdReceived += receivedAmount
      }
    }
  }

  const currencyOrder = ["CNY", "USD"]
  const currencyTotals = Array.from(currencyMap.values()).sort((a, b) => {
    const ia = currencyOrder.indexOf(a.currency)
    const ib = currencyOrder.indexOf(b.currency)
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib)
    return a.currency.localeCompare(b.currency)
  })

  const departmentStats = Array.from(deptMap.values()).sort((a, b) => {
    if (b.dealCount !== a.dealCount) return b.dealCount - a.dealCount
    return a.departmentName.localeCompare(b.departmentName, "zh-CN")
  })

  const monthlyTrends = Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month))

  return {
    total: rows.length,
    pendingAllocation,
    awaitingOps,
    opsReceived,
    staffingConfirmed,
    deliveryIssue,
    missingSignedDateCount,
    missingBaseFeeCount,
    currencyTotals,
    departmentStats,
    monthlyTrends,
  }
}

export function formatMoneyDisplay(amount: number | null, currency: string | null | undefined): string {
  if (amount === null || !Number.isFinite(amount)) return "—"
  const code = (currency ?? "").trim().toUpperCase()
  if (code === "CNY" || code === "USD") {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
    }).format(amount)
  }
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(amount)
}

export function formatPercentDisplay(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—"
  return `${(ratio * 100).toFixed(2)}%`
}

type MatrixAccumulator = {
  salespersonKey: string
  salespersonLabel: string
  isTotalRow: boolean
  totalContracts: number
  assignedCount: number
  pendingCount: number
  confirmedCount: number
  deliveryIssueCount: number
  hasBaseFee: boolean
  baseFeeCnyEquivalent: number
  baseFeeRawCny: number
  baseFeeRawUsd: number
  hasReceived: boolean
  receivedCnyEquivalent: number
  receivedRawCny: number
  receivedRawUsd: number
  departmentSet: Set<string>
}

function createMatrixAccumulator(salespersonKey: string, salespersonLabel: string, isTotalRow: boolean): MatrixAccumulator {
  return {
    salespersonKey,
    salespersonLabel,
    isTotalRow,
    totalContracts: 0,
    assignedCount: 0,
    pendingCount: 0,
    confirmedCount: 0,
    deliveryIssueCount: 0,
    hasBaseFee: false,
    baseFeeCnyEquivalent: 0,
    baseFeeRawCny: 0,
    baseFeeRawUsd: 0,
    hasReceived: false,
    receivedCnyEquivalent: 0,
    receivedRawCny: 0,
    receivedRawUsd: 0,
    departmentSet: new Set<string>(),
  }
}

function addRowToAccumulator(acc: MatrixAccumulator, row: AllocationRow, usdToCnyRate: number) {
  acc.totalContracts += 1
  const status = getAllocationStatusKey(row)
  if (isRowAssigned(row)) acc.assignedCount += 1
  else acc.pendingCount += 1
  if (status === "staffing_confirmed") acc.confirmedCount += 1
  if (status === "delivery_issue") acc.deliveryIssueCount += 1

  const baseFee = parseAllocationAmount(row.base_fee)
  const baseCurrency = normalizeCurrency(row.currency)
  if (baseFee !== null) {
    acc.hasBaseFee = true
    if (baseCurrency === "USD") {
      acc.baseFeeRawUsd += baseFee
      acc.baseFeeCnyEquivalent += baseFee * usdToCnyRate
    } else {
      acc.baseFeeRawCny += baseFee
      acc.baseFeeCnyEquivalent += baseFee
    }
  }

  const received = parseAllocationAmount(row.received_amount)
  const receivedCurrency = normalizeCurrency(row.received_currency || row.currency)
  if (received !== null) {
    acc.hasReceived = true
    if (receivedCurrency === "USD") {
      acc.receivedRawUsd += received
      acc.receivedCnyEquivalent += received * usdToCnyRate
    } else {
      acc.receivedRawCny += received
      acc.receivedCnyEquivalent += received
    }
  }

  for (const handoff of row.handoffs) {
    if (handoff.departmentName) acc.departmentSet.add(handoff.departmentName)
  }
}

function finalizeMatrixAccumulator(acc: MatrixAccumulator): AllocationSalesMatrixRow {
  const baseTotal = acc.hasBaseFee ? acc.baseFeeCnyEquivalent : null
  const receivedTotal = acc.hasReceived ? acc.receivedCnyEquivalent : null
  return {
    salespersonKey: acc.salespersonKey,
    salespersonLabel: acc.salespersonLabel,
    isTotalRow: acc.isTotalRow,
    totalContracts: acc.totalContracts,
    assignedCount: acc.assignedCount,
    pendingCount: acc.pendingCount,
    confirmedCount: acc.confirmedCount,
    deliveryIssueCount: acc.deliveryIssueCount,
    assignedRate: acc.totalContracts > 0 ? acc.assignedCount / acc.totalContracts : null,
    confirmedRate: acc.totalContracts > 0 ? acc.confirmedCount / acc.totalContracts : null,
    baseFeeCnyEquivalent: baseTotal,
    baseFeeRawCny: acc.baseFeeRawCny,
    baseFeeRawUsd: acc.baseFeeRawUsd,
    receivedCnyEquivalent: receivedTotal,
    receivedRawCny: acc.receivedRawCny,
    receivedRawUsd: acc.receivedRawUsd,
    receivedRate: baseTotal !== null && baseTotal > 0 && receivedTotal !== null ? receivedTotal / baseTotal : null,
    departmentNames: Array.from(acc.departmentSet).sort((a, b) => a.localeCompare(b, "zh-CN")),
  }
}

export function buildAllocationSalesMatrix(
  rows: AllocationRow[],
  options: {
    granularity: AllocationMatrixGranularity
    year?: string // "all" | "2026"
    usdToCnyRate?: number
  },
): AllocationSalesMatrix {
  const rate = options.usdToCnyRate && Number.isFinite(options.usdToCnyRate) && options.usdToCnyRate > 0
    ? options.usdToCnyRate
    : 7
  const targetYear = options.year && options.year !== "all" ? options.year : null

  const periodBuckets = new Map<string, { total: MatrixAccumulator; bySales: Map<string, MatrixAccumulator> }>()
  const grandTotalAcc = createMatrixAccumulator("__all__", "全周期整体", true)

  for (const row of rows) {
    const rawPeriod = options.granularity === "quarter"
      ? extractContractQuarter(row.signed_on)
      : extractContractMonth(row.signed_on)

    if (targetYear && (!rawPeriod || !rawPeriod.startsWith(targetYear))) {
      continue
    }

    const periodKey = rawPeriod ?? "__missing__"
    let bucket = periodBuckets.get(periodKey)
    if (!bucket) {
      bucket = {
        total: createMatrixAccumulator("__total__", "公司整体", true),
        bySales: new Map<string, MatrixAccumulator>(),
      }
      periodBuckets.set(periodKey, bucket)
    }

    const rawSales = row.salesperson?.trim() || ""
    const salesKey = rawSales || "__unassigned__"
    const salesLabel = rawSales || "未指定销售"
    let salesAcc = bucket.bySales.get(salesKey)
    if (!salesAcc) {
      salesAcc = createMatrixAccumulator(salesKey, salesLabel, false)
      bucket.bySales.set(salesKey, salesAcc)
    }

    addRowToAccumulator(salesAcc, row, rate)
    addRowToAccumulator(bucket.total, row, rate)
    addRowToAccumulator(grandTotalAcc, row, rate)
  }

  const sortedPeriodKeys = Array.from(periodBuckets.keys()).sort((a, b) => {
    if (a === "__missing__") return 1
    if (b === "__missing__") return -1
    return b.localeCompare(a)
  })

  const periods: AllocationSalesMatrixPeriod[] = sortedPeriodKeys.map(periodKey => {
    const bucket = periodBuckets.get(periodKey)!
    const salesRows = Array.from(bucket.bySales.values())
      .map(finalizeMatrixAccumulator)
      .sort((a, b) => {
        if (b.totalContracts !== a.totalContracts) return b.totalContracts - a.totalContracts
        const amtDiff = (b.baseFeeCnyEquivalent ?? -1) - (a.baseFeeCnyEquivalent ?? -1)
        if (amtDiff !== 0) return amtDiff
        return a.salespersonLabel.localeCompare(b.salespersonLabel, "zh-CN")
      })

    return {
      periodKey,
      periodLabel: formatContractPeriodLabel(periodKey, options.granularity),
      salesRows,
      totalRow: finalizeMatrixAccumulator(bucket.total),
    }
  })

  return {
    granularity: options.granularity,
    usdToCnyRate: rate,
    periods,
    grandTotal: finalizeMatrixAccumulator(grandTotalAcc),
  }
}

const QUARTER_PERIOD_SPECS = [
  { suffix: "Q1", label: "1-3月" },
  { suffix: "Q2", label: "4-6月份" },
  { suffix: "Q3", label: "7-9月份" },
  { suffix: "Q4", label: "10-12月份" },
] as const

const CHINESE_NUMERAL_ORDER: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

function departmentDisplaySortKey(name: string): [number, number, string] {
  const numMatch = name.match(/(效果营销|运营)([一二三四五六七八九十])部/)
  if (numMatch) {
    return [0, CHINESE_NUMERAL_ORDER[numMatch[2]] ?? 99, name]
  }
  return [1, 99, name]
}

/**
 * 按「部门 × 年度总客户 × 季度(1-3/4-6/7-9/10-12月)或月份 × Google/Facebook/合计」构建新客户分配情况矩阵。
 * - annualUniqueCustomers：该部门该年度承接的去重合同数（同单同时含 Google 与 Facebook 计 1）
 * - 每周期内 google / facebook 统计含 performance/google 与 performance/meta 的单数；
 *   若该部门该单不含 Google/Facebook 但含其他服务（如 SEO/建站/品牌），计入 other=1；
 *   total = google + facebook + other（效果部仅 GG/FB 时严格等于 Google + Facebook）。
 */
export function buildAllocationDepartmentPeriodMatrix(
  rows: AllocationRow[],
  options: {
    year: string
    granularity: AllocationMatrixGranularity
  },
): AllocationDeptPeriodMatrix {
  const periods =
    options.granularity === "quarter"
      ? QUARTER_PERIOD_SPECS.map(q => ({
          periodKey: `${options.year}-${q.suffix}`,
          periodLabel: q.label,
        }))
      : Array.from({ length: 12 }, (_, idx) => {
          const m = idx + 1
          return {
            periodKey: `${options.year}-${String(m).padStart(2, "0")}`,
            periodLabel: `${m}月`,
          }
        })

  const periodIndexByKey = new Map(periods.map((p, idx) => [p.periodKey, idx]))

  type DeptAcc = {
    departmentId: string
    departmentName: string
    annualRowIds: Set<string>
    buckets: AllocationDeptPeriodBucket[]
  }

  const deptMap = new Map<string, DeptAcc>()

  for (const row of rows) {
    const periodKey =
      options.granularity === "quarter"
        ? extractContractQuarter(row.signed_on)
        : extractContractMonth(row.signed_on)
    if (!periodKey) continue
    const bucketIdx = periodIndexByKey.get(periodKey)
    if (bucketIdx === undefined) continue

    const rowKey = `${row.source}:${row.id}`
    const seenDeptInRow = new Set<string>()

    for (const handoff of row.handoffs) {
      if (!handoff.departmentId || seenDeptInRow.has(handoff.departmentId)) continue
      seenDeptInRow.add(handoff.departmentId)

      let acc = deptMap.get(handoff.departmentId)
      if (!acc) {
        acc = {
          departmentId: handoff.departmentId,
          departmentName: handoff.departmentName,
          annualRowIds: new Set<string>(),
          buckets: periods.map(p => ({
            periodKey: p.periodKey,
            periodLabel: p.periodLabel,
            google: 0,
            facebook: 0,
            other: 0,
            total: 0,
          })),
        }
        deptMap.set(handoff.departmentId, acc)
      }

      acc.annualRowIds.add(rowKey)
      const services = Array.isArray(handoff.services) ? handoff.services : []
      const hasGoogle = services.includes("performance/google")
      const hasFacebook = services.includes("performance/meta")
      const hasOther = services.some(s => s !== "performance/google" && s !== "performance/meta")

      const bucket = acc.buckets[bucketIdx]
      if (hasGoogle) bucket.google += 1
      if (hasFacebook) bucket.facebook += 1
      if (!hasGoogle && !hasFacebook && (hasOther || services.length === 0)) {
        bucket.other += 1
      }
      bucket.total = bucket.google + bucket.facebook + bucket.other
    }
  }

  const deptRows: AllocationDeptPeriodRow[] = Array.from(deptMap.values())
    .map(acc => ({
      departmentId: acc.departmentId,
      departmentName: acc.departmentName,
      annualUniqueCustomers: acc.annualRowIds.size,
      buckets: acc.buckets,
    }))
    .sort((a, b) => {
      const ka = departmentDisplaySortKey(a.departmentName)
      const kb = departmentDisplaySortKey(b.departmentName)
      if (ka[0] !== kb[0]) return ka[0] - kb[0]
      if (ka[1] !== kb[1]) return ka[1] - kb[1]
      return ka[2].localeCompare(kb[2], "zh-CN")
    })

  const totalBuckets: AllocationDeptPeriodBucket[] = periods.map((p, idx) => {
    let google = 0
    let facebook = 0
    let other = 0
    for (const r of deptRows) {
      google += r.buckets[idx].google
      facebook += r.buckets[idx].facebook
      other += r.buckets[idx].other
    }
    return {
      periodKey: p.periodKey,
      periodLabel: p.periodLabel,
      google,
      facebook,
      other,
      total: google + facebook + other,
    }
  })

  return {
    year: options.year,
    granularity: options.granularity,
    periods,
    rows: deptRows,
    totals: {
      annualUniqueCustomers: deptRows.reduce((sum, r) => sum + r.annualUniqueCustomers, 0),
      buckets: totalBuckets,
    },
  }
}
