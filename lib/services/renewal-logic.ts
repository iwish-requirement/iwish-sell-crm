const COOPERATION_MODE_LABELS: Record<string, string> = {
  fixed_quarter: "固定季度服务费",
  spend_ratio: "消耗比例服务费",
  base_bonus: "基础服务费+激励奖金",
}

const SERVICE_PLATFORM_GROUPS: readonly {
  key: string
  label: string
  options: readonly (readonly [string, string])[]
}[] = [
  {
    key: "performance",
    label: "效果营销服务",
    options: [
      ["google", "Google"],
      ["meta", "Meta"],
      ["criteo", "Criteo"],
      ["bing", "Bing"],
      ["pinterest", "Pinterest"],
      ["tiktok", "TikTok"],
      ["ctv", "CTV 电视广告"],
    ],
  },
  {
    key: "brand",
    label: "品牌营销服务",
    options: [
      ["influencer", "红人营销服务"],
      ["social", "社媒营销服务"],
      ["edm", "EDM 营销服务"],
      ["pr", "PR 营销服务"],
      ["full_service", "全案营销服务"],
    ],
  },
  {
    key: "seo",
    label: "SEO营销服务",
    options: [
      ["seo", "SEO营销服务"],
      ["sem", "SEM营销服务"],
    ],
  },
  { key: "website", label: "网站建站服务", options: [] },
  { key: "creative", label: "素材服务", options: [] },
]

export const RENEWAL_REMINDER_MILESTONES = [45, 30, 20, 15, 7, 6, 5, 4, 3, 2, 1] as const

export type RenewalStatus = "pending" | "following" | "at_risk" | "renewed" | "lost" | "legacy"
export type RenewalJudgmentSource = "manual" | "auto_contract"

export const RENEWAL_STATUS_META: Record<
  RenewalStatus,
  { label: string; badgeClass: string; rowClass: string; stopsReminder: boolean }
> = {
  pending: {
    label: "待跟进",
    badgeClass: "border-slate-300 bg-slate-50 text-slate-700",
    rowClass: "",
    stopsReminder: false,
  },
  following: {
    label: "跟进中",
    badgeClass: "border-blue-300 bg-blue-50 text-blue-700",
    rowClass: "",
    stopsReminder: false,
  },
  at_risk: {
    label: "危机",
    badgeClass: "border-red-300 bg-red-50 text-red-700",
    rowClass: "bg-red-50/40 hover:bg-red-50/70",
    stopsReminder: false,
  },
  renewed: {
    label: "已续费（已到账）",
    badgeClass: "border-emerald-300 bg-emerald-50 text-emerald-700",
    rowClass: "bg-emerald-50/40 hover:bg-emerald-50/70",
    stopsReminder: true,
  },
  lost: {
    label: "失效（不续费）",
    badgeClass: "border-zinc-300 bg-zinc-100 text-zinc-600",
    rowClass: "bg-zinc-100/60 hover:bg-zinc-100/90 text-muted-foreground",
    stopsReminder: true,
  },
  legacy: {
    label: "遗留客户",
    badgeClass: "border-amber-300 bg-amber-50 text-amber-800",
    rowClass: "bg-amber-50/40 hover:bg-amber-50/70",
    stopsReminder: false,
  },
}

export const AD_SETTLEMENT_METHOD_OPTIONS = [
  "按月账单结算",
  "自动付款",
  "其他渠道结算",
  "无",
] as const

export type RenewalOpsDepartment = {
  id: string
  name: string
}

export type RenewalCenterRow = {
  leadId: string
  rootLeadId: string
  companyName: string
  mainlandCompanyName?: string | null
  hongKongCompanyName?: string | null
  shortName?: string | null
  contractNumber?: string | null
  contractKind: "initial" | "renewal" | string
  website?: string | null
  accountCurrency?: string | null
  cooperationMode?: string | null
  firstCooperationDate?: string | null
  serviceStartsOn?: string | null
  serviceEndsOn?: string | null
  lastCooperationAmount?: string | null
  renewalCurrency?: string | null
  isFirstRenewal: boolean
  nonQuarterlySpendUsd?: number | null
  expectedRenewalDate?: string | null
  month?: string | null
  daysToRenewal?: number | null
  salesOwnerId?: string | null
  salesOwnerName?: string | null
  services?: Record<string, string[]> | null
  adAccountSettlementMethod?: string | null
  renewalStatus: RenewalStatus
  judgmentSource: RenewalJudgmentSource
  salesNote?: string | null
  contractFollowup?: string | null
  lostReason?: string | null
  lostOn?: string | null
  receivedAmount?: number | null
  receivedCurrency?: string | null
  receivedAt?: string | null
  opsDepartments: RenewalOpsDepartment[]
  linkedRenewalLeadId?: string | null
  linkedRenewalContractNumber?: string | null
  linkedRenewalSubmitted: boolean
  linkedRenewalFinanceConfirmed: boolean
  signedOn?: string | null
  submittedAt?: string | null
  canEdit: boolean
}

export type RenewalCenterWorkspace = {
  today: string
  rows: RenewalCenterRow[]
  canManageContracts: boolean
}

export type RenewalRecordUpdatePayload = {
  expectedRenewalDate?: string | null
  accountCurrency?: string | null
  nonQuarterlySpendUsd?: string | null
  adAccountSettlementMethod?: string | null
  renewalStatus?: RenewalStatus
  salesNote?: string | null
  contractFollowup?: string | null
  lostReason?: string | null
  lostOn?: string | null
  receivedAmount?: string | null
  receivedCurrency?: string | null
  receivedAt?: string | null
}

export type RenewalFilterState = {
  search: string
  timeWindow: "45d" | "90d" | "all" | "overdue" | "no_date"
  month: string
  opsDepartmentId: string
  salesOwner: string
  status: "all" | RenewalStatus
  firstRenewalOnly: "all" | "yes" | "no"
}

export type RenewalDashboardSummary = {
  total: number
  dueWithin45Days: number
  dueWithin7Days: number
  overdueCount: number
  renewedCount: number
  atRiskCount: number
  lostCount: number
  firstRenewalCount: number
  firstRenewalRenewedCount: number
  expectedCny: number
  expectedUsd: number
  receivedCny: number
  receivedUsd: number
}

export function formatCooperationModeLabel(code: string | null | undefined): string {
  if (!code) return "—"
  return COOPERATION_MODE_LABELS[code] ?? code
}

export function formatRenewalPlatforms(services: Record<string, string[]> | null | undefined): string[] {
  if (!services || typeof services !== "object") return []
  const labels: string[] = []
  for (const group of SERVICE_PLATFORM_GROUPS) {
    if (!Object.hasOwn(services, group.key)) continue
    const selected = services[group.key]
    if (!Array.isArray(selected)) continue
    if (group.options.length === 0) {
      labels.push(group.label)
      continue
    }
    for (const [optId, optLabel] of group.options) {
      if (selected.includes(optId)) labels.push(optLabel)
    }
  }
  return labels
}

export function isRenewalClosed(status: RenewalStatus): boolean {
  return RENEWAL_STATUS_META[status]?.stopsReminder ?? false
}

export function resolveReminderMilestone(daysToRenewal: number | null | undefined, status: RenewalStatus): {
  hitToday: number | null
  nextMilestone: number | null
} {
  if (daysToRenewal === null || daysToRenewal === undefined || isRenewalClosed(status)) {
    return { hitToday: null, nextMilestone: null }
  }
  const hitToday = (RENEWAL_REMINDER_MILESTONES as readonly number[]).includes(daysToRenewal)
    ? daysToRenewal
    : null
  const nextMilestone = RENEWAL_REMINDER_MILESTONES.find(day => day < daysToRenewal) ?? null
  return { hitToday, nextMilestone }
}

export function formatDaysToRenewalLabel(row: RenewalCenterRow): string {
  if (row.renewalStatus === "renewed") {
    return row.judgmentSource === "auto_contract" ? "已续费（续约单到账自动判定）" : "已续费（人工核销）"
  }
  if (row.renewalStatus === "lost") return "已失效（停止提醒）"
  if (!row.expectedRenewalDate || row.daysToRenewal === null || row.daysToRenewal === undefined) {
    return "待补预计续费日"
  }
  if (row.daysToRenewal < 0) return `已到期 ${Math.abs(row.daysToRenewal)} 天`
  if (row.daysToRenewal === 0) return "今天到期"
  if (row.daysToRenewal <= 7) return `剩余 ${row.daysToRenewal} 天（每日提醒）`
  if (row.daysToRenewal <= 45) return `剩余 ${row.daysToRenewal} 天`
  return `距到期 ${row.daysToRenewal} 天`
}

export function filterRenewalRows(rows: RenewalCenterRow[], filter: RenewalFilterState): RenewalCenterRow[] {
  const query = filter.search.trim().toLowerCase()

  return rows.filter(row => {
    if (query) {
      const platforms = formatRenewalPlatforms(row.services)
      const deptNames = row.opsDepartments.map(d => d.name)
      const candidates = [
        row.companyName,
        row.mainlandCompanyName,
        row.hongKongCompanyName,
        row.shortName,
        row.contractNumber,
        row.website,
        row.salesOwnerName,
        row.salesNote,
        row.contractFollowup,
        ...platforms,
        ...deptNames,
      ]
      if (!candidates.some(value => value?.toLowerCase().includes(query))) return false
    }

    if (filter.timeWindow === "45d") {
      if (row.daysToRenewal === null || row.daysToRenewal === undefined) return false
      if (row.daysToRenewal < -30 || row.daysToRenewal > 45) return false
    } else if (filter.timeWindow === "90d") {
      if (row.daysToRenewal === null || row.daysToRenewal === undefined) return false
      if (row.daysToRenewal < -30 || row.daysToRenewal > 90) return false
    } else if (filter.timeWindow === "overdue") {
      if (row.daysToRenewal === null || row.daysToRenewal === undefined || row.daysToRenewal >= 0) return false
    } else if (filter.timeWindow === "no_date") {
      if (row.expectedRenewalDate) return false
    }

    if (filter.month !== "all") {
      if (filter.month === "__missing__") {
        if (row.month) return false
      } else if (row.month !== filter.month) {
        return false
      }
    }

    if (filter.opsDepartmentId !== "all") {
      if (filter.opsDepartmentId === "__unassigned__") {
        if (row.opsDepartments.length > 0) return false
      } else if (!row.opsDepartments.some(d => d.id === filter.opsDepartmentId)) {
        return false
      }
    }

    if (filter.salesOwner !== "all") {
      if ((row.salesOwnerName ?? "") !== filter.salesOwner) return false
    }

    if (filter.status !== "all" && row.renewalStatus !== filter.status) {
      return false
    }

    if (filter.firstRenewalOnly === "yes" && !row.isFirstRenewal) return false
    if (filter.firstRenewalOnly === "no" && row.isFirstRenewal) return false

    return true
  })
}

export function buildRenewalDashboardSummary(rows: RenewalCenterRow[]): RenewalDashboardSummary {
  const summary: RenewalDashboardSummary = {
    total: rows.length,
    dueWithin45Days: 0,
    dueWithin7Days: 0,
    overdueCount: 0,
    renewedCount: 0,
    atRiskCount: 0,
    lostCount: 0,
    firstRenewalCount: 0,
    firstRenewalRenewedCount: 0,
    expectedCny: 0,
    expectedUsd: 0,
    receivedCny: 0,
    receivedUsd: 0,
  }

  for (const row of rows) {
    const closed = isRenewalClosed(row.renewalStatus)
    if (!closed && row.daysToRenewal !== null && row.daysToRenewal !== undefined) {
      if (row.daysToRenewal < 0) summary.overdueCount += 1
      else if (row.daysToRenewal <= 45) {
        summary.dueWithin45Days += 1
        if (row.daysToRenewal <= 7) summary.dueWithin7Days += 1
      }
    }
    if (row.renewalStatus === "renewed") summary.renewedCount += 1
    if (row.renewalStatus === "at_risk") summary.atRiskCount += 1
    if (row.renewalStatus === "lost") summary.lostCount += 1
    if (row.isFirstRenewal) {
      summary.firstRenewalCount += 1
      if (row.renewalStatus === "renewed") summary.firstRenewalRenewedCount += 1
    }

    const expected = row.lastCooperationAmount ? Number(row.lastCooperationAmount.replace(/,/g, "")) : NaN
    if (Number.isFinite(expected)) {
      if (row.renewalCurrency === "CNY") summary.expectedCny += expected
      else if (row.renewalCurrency === "USD") summary.expectedUsd += expected
    }
    if (row.receivedAmount !== null && row.receivedAmount !== undefined && Number.isFinite(Number(row.receivedAmount))) {
      const rec = Number(row.receivedAmount)
      const recCurr = row.receivedCurrency || row.renewalCurrency
      if (recCurr === "CNY") summary.receivedCny += rec
      else if (recCurr === "USD") summary.receivedUsd += rec
    }
  }

  return summary
}
