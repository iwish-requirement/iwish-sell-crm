"use client"

import { useContext, useEffect, useMemo, useState } from "react"
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Building2,
  CheckCircle2,
  Clock,
  Columns3,
  ExternalLink,
  FilePlus2,
  RefreshCcw,
  RotateCcw,
  Wallet,
} from "lucide-react"
import { toast } from "sonner"
import { MePermissionsContext } from "@/components/app-root"
import { DealContractSubmissionDialog } from "@/components/deal-contract-submission"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { getBrowserSupabaseClient } from "@/lib/supabase/client"
import { formatMoneyDisplay } from "@/lib/services/allocation-analytics"
import { calculateServiceEndDate } from "@/lib/services/deal-contract-fields"
import {
  AD_SETTLEMENT_METHOD_OPTIONS,
  RENEWAL_STATUS_META,
  buildRenewalDashboardSummary,
  filterRenewalRows,
  formatCooperationModeLabel,
  formatDaysToRenewalLabel,
  formatRenewalPlatforms,
  loadRenewalCenterWorkspace,
  resolveReminderMilestone,
  saveRenewalRecord,
  type RenewalCenterRow,
  type RenewalCenterWorkspace,
  type RenewalFilterState,
  type RenewalStatus,
} from "@/lib/services/renewals"

const TIME_WINDOW_OPTIONS: { value: RenewalFilterState["timeWindow"]; label: string }[] = [
  { value: "all", label: "全部合同" },
  { value: "45d", label: "45 天预警窗口" },
  { value: "90d", label: "未来 90 天" },
  { value: "overdue", label: "已到期未续" },
  { value: "no_date", label: "待补预计续费日" },
]

export function RenewalCenter() {
  const mePermissions = useContext(MePermissionsContext)
  const [focusLeadId, setFocusLeadId] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window === "undefined") return
    const params = new URLSearchParams(window.location.search)
    const lead = params.get("lead")
    if (lead) setFocusLeadId(lead)
  }, [])

  const [workspace, setWorkspace] = useState<RenewalCenterWorkspace | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)

  const [search, setSearch] = useState("")
  const [timeWindow, setTimeWindow] = useState<RenewalFilterState["timeWindow"]>("all")
  const [month, setMonth] = useState("all")
  const [opsDepartmentId, setOpsDepartmentId] = useState("all")
  const [salesOwner, setSalesOwner] = useState("all")
  const [statusFilter, setStatusFilter] = useState<"all" | RenewalStatus>("all")
  const [firstRenewalOnly, setFirstRenewalOnly] = useState<"all" | "yes" | "no">("all")
  const [showAllColumns, setShowAllColumns] = useState(false)

  const [editingRow, setEditingRow] = useState<RenewalCenterRow | null>(null)
  const [quickSavingLeadId, setQuickSavingLeadId] = useState<string | null>(null)
  const [handledFocusId, setHandledFocusId] = useState<string | null>(null)
  const [renewalDialogTarget, setRenewalDialogTarget] = useState<{
    leadId: string
    companyName: string
    salesperson: string | null
  } | null>(null)

  useEffect(() => {
    let active = true

    async function load() {
      if (!mePermissions) return
      if (!mePermissions.canReadContracts) {
        if (!active) return
        setWorkspace(null)
        setIsLoading(false)
        setLoadError("no-permission")
        return
      }
      setIsLoading(true)
      setLoadError(null)
      try {
        const data = await loadRenewalCenterWorkspace()
        if (!active) return
        setWorkspace(data)
        setIsLoading(false)
      } catch (error) {
        console.error("Failed to load renewal center workspace", error)
        if (!active) return
        setWorkspace(null)
        setIsLoading(false)
        setLoadError("error")
      }
    }

    void load()
    return () => { active = false }
  }, [mePermissions, refreshTick])

  useEffect(() => {
    if (!focusLeadId || !workspace || handledFocusId === focusLeadId) return
    const target = workspace.rows.find(row => row.leadId === focusLeadId)
    if (target) {
      setEditingRow(target)
      setHandledFocusId(focusLeadId)
    }
  }, [focusLeadId, workspace, handledFocusId])

  const allRows = workspace?.rows ?? []

  const monthOptions = useMemo(() => {
    const set = new Set<string>()
    let hasMissing = false
    for (const row of allRows) {
      if (row.month) set.add(row.month)
      else hasMissing = true
    }
    return {
      months: Array.from(set).sort((a, b) => a.localeCompare(b)),
      hasMissing,
    }
  }, [allRows])

  const opsDepartmentOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of allRows) {
      for (const dept of row.opsDepartments) {
        if (dept.id && !map.has(dept.id)) map.set(dept.id, dept.name)
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
  }, [allRows])

  const salesOwnerOptions = useMemo(() => {
    const set = new Set<string>()
    for (const row of allRows) {
      if (row.salesOwnerName) set.add(row.salesOwnerName)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"))
  }, [allRows])

  const filteredRows = useMemo(() => {
    return filterRenewalRows(allRows, {
      search,
      timeWindow,
      month,
      opsDepartmentId,
      salesOwner,
      status: statusFilter,
      firstRenewalOnly,
    })
  }, [allRows, search, timeWindow, month, opsDepartmentId, salesOwner, statusFilter, firstRenewalOnly])

  const summary = useMemo(() => buildRenewalDashboardSummary(filteredRows), [filteredRows])

  const hasActiveFilters =
    search.trim() !== "" ||
    timeWindow !== "all" ||
    month !== "all" ||
    opsDepartmentId !== "all" ||
    salesOwner !== "all" ||
    statusFilter !== "all" ||
    firstRenewalOnly !== "all"

  function resetFilters() {
    setSearch("")
    setTimeWindow("all")
    setMonth("all")
    setOpsDepartmentId("all")
    setSalesOwner("all")
    setStatusFilter("all")
    setFirstRenewalOnly("all")
  }

  async function handleQuickSetRenewalDate(row: RenewalCenterRow, months: number) {
    const computed = calculateServiceEndDate(row.serviceStartsOn ?? undefined, months)
    if (!computed) return
    setQuickSavingLeadId(row.leadId)
    try {
      await saveRenewalRecord(row.leadId, { expectedRenewalDate: computed })
      toast.success(`已设置预计续费时间：${computed}`)
      setRefreshTick(v => v + 1)
    } catch {
      toast.error("设置预计续费时间失败，请重试")
    } finally {
      setQuickSavingLeadId(null)
    }
  }

  async function handleCreateRenewalContract(row: RenewalCenterRow) {
    try {
      const { data, error } = await getBrowserSupabaseClient().rpc("rpc_deal_renewal_create", {
        p_parent_id: row.leadId,
      })
      if (error || !data) throw error ?? new Error("no_id")
      toast.success("已创建续约合同", {
        description: "已带入上期公司与服务板块，请补充新合同编号、金额及新服务期；财务确认到账后自动闭环续费状态。",
      })
      setEditingRow(null)
      setRenewalDialogTarget({
        leadId: String(data),
        companyName: row.companyName,
        salesperson: row.salesOwnerName ?? null,
      })
      setRefreshTick(v => v + 1)
    } catch (error) {
      const message = String((error as { message?: string })?.message ?? "")
      toast.error("创建续约合同失败", {
        description: message.includes("ERR_NO_PERMISSION")
          ? "仅负责销售本人或合同管理员可创建续约合同。"
          : "请稍后重试。",
      })
    }
  }

  const hasNoPermission = loadError === "no-permission"

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">续费中心</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={showAllColumns ? "default" : "outline"}
            size="sm"
            onClick={() => setShowAllColumns(prev => !prev)}
          >
            <Columns3 className="mr-1.5 h-4 w-4" />
            {showAllColumns ? "精简视图" : "展开全部字段（21项）"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshTick(v => v + 1)}
          >
            <RefreshCcw className="mr-1.5 h-4 w-4" />
            刷新
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">应续费合同数</CardTitle>
            <RefreshCcw className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            {isLoading ? <Skeleton className="h-8 w-14" /> : (
              <>
                <p className="text-2xl font-bold">{summary.total}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  首次续费 {summary.firstRenewalCount}（已续 {summary.firstRenewalRenewedCount}）
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">45 天内待跟进</CardTitle>
            <Clock className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            {isLoading ? <Skeleton className="h-8 w-14" /> : (
              <>
                <p className="text-2xl font-bold text-amber-600">{summary.dueWithin45Days}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  7 天内紧急 {summary.dueWithin7Days} · 已逾期 {summary.overdueCount}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">已续费（已到账）</CardTitle>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </CardHeader>
          <CardContent>
            {isLoading ? <Skeleton className="h-8 w-14" /> : (
              <>
                <p className="text-2xl font-bold text-emerald-600">{summary.renewedCount}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  续回率 {summary.total > 0 ? `${Math.round((summary.renewedCount / summary.total) * 100)}%` : "—"}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">危机 / 失效</CardTitle>
            <AlertTriangle className="h-4 w-4 text-destructive" />
          </CardHeader>
          <CardContent>
            {isLoading ? <Skeleton className="h-8 w-14" /> : (
              <>
                <p className="text-2xl font-bold text-destructive">{summary.atRiskCount}</p>
                <p className="mt-1 text-xs text-muted-foreground">失效（不续费）{summary.lostCount}</p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">预计 vs 实收金额</CardTitle>
            <Wallet className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="space-y-1 text-xs">
            {isLoading ? <Skeleton className="h-8 w-24" /> : (
              <>
                {(summary.expectedCny > 0 || summary.receivedCny > 0) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">CNY</span>
                    <span className="font-semibold">
                      {formatMoneyDisplay(summary.receivedCny, "CNY")} / {formatMoneyDisplay(summary.expectedCny, "CNY")}
                    </span>
                  </div>
                )}
                {(summary.expectedUsd > 0 || summary.receivedUsd > 0) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-muted-foreground">USD</span>
                    <span className="font-semibold">
                      {formatMoneyDisplay(summary.receivedUsd, "USD")} / {formatMoneyDisplay(summary.expectedUsd, "USD")}
                    </span>
                  </div>
                )}
                {summary.expectedCny === 0 && summary.expectedUsd === 0 && summary.receivedCny === 0 && summary.receivedUsd === 0 && (
                  <p className="text-muted-foreground">暂无金额统计</p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3">
        <Input
          className="h-9 sm:w-56"
          placeholder="搜索客户、网址、合同号、销售、备注"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />

        <Select value={timeWindow} onValueChange={value => setTimeWindow(value as RenewalFilterState["timeWindow"])}>
          <SelectTrigger className="h-9 w-[145px] text-sm">
            <SelectValue placeholder="到期窗口" />
          </SelectTrigger>
          <SelectContent>
            {TIME_WINDOW_OPTIONS.map(option => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger className="h-9 w-[140px] text-sm">
            <SelectValue placeholder="续费月份" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部月份</SelectItem>
            {monthOptions.months.map(m => (
              <SelectItem key={m} value={m}>{m}</SelectItem>
            ))}
            {monthOptions.hasMissing && <SelectItem value="__missing__">未设预计续费日</SelectItem>}
          </SelectContent>
        </Select>

        <Select value={opsDepartmentId} onValueChange={setOpsDepartmentId}>
          <SelectTrigger className="h-9 w-[160px] text-sm">
            <SelectValue placeholder="运营承接部门" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部运营部门</SelectItem>
            <SelectItem value="__unassigned__">未分配运营部门</SelectItem>
            {opsDepartmentOptions.map(dept => (
              <SelectItem key={dept.id} value={dept.id}>{dept.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={salesOwner} onValueChange={setSalesOwner}>
          <SelectTrigger className="h-9 w-[135px] text-sm">
            <SelectValue placeholder="签单/跟进人" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部销售</SelectItem>
            {salesOwnerOptions.map(owner => (
              <SelectItem key={owner} value={owner}>{owner}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={statusFilter} onValueChange={value => setStatusFilter(value as "all" | RenewalStatus)}>
          <SelectTrigger className="h-9 w-[150px] text-sm">
            <SelectValue placeholder="续费判断" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部续费状态</SelectItem>
            {(Object.keys(RENEWAL_STATUS_META) as RenewalStatus[]).map(key => (
              <SelectItem key={key} value={key}>{RENEWAL_STATUS_META[key].label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={firstRenewalOnly} onValueChange={value => setFirstRenewalOnly(value as "all" | "yes" | "no")}>
          <SelectTrigger className="h-9 w-[130px] text-sm">
            <SelectValue placeholder="首次续费" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部客户</SelectItem>
            <SelectItem value="yes">仅首次续费</SelectItem>
            <SelectItem value="no">非首次续费</SelectItem>
          </SelectContent>
        </Select>

        {hasActiveFilters && (
          <Button type="button" variant="ghost" size="sm" className="h-9" onClick={resetFilters}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" />重置
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base font-bold text-foreground">
            续费跟进明细（{filteredRows.length} 条）
          </CardTitle>
          <span className="text-xs text-muted-foreground">
            点击任意行「跟进 / 判断」可编辑全部字段或一键发起续约合同
          </span>
        </CardHeader>
        <CardContent className="p-0">
          {hasNoPermission ? (
            <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground">
              <AlertCircle className="h-4 w-4" />
              <span>当前账号无权访问续费中心，如需调整合同相关权限，请联系系统管理员。</span>
            </div>
          ) : isLoading ? (
            <div className="space-y-3 p-6">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : loadError === "error" ? (
            <div className="flex items-center gap-2 p-6 text-sm text-destructive">
              <AlertCircle className="h-4 w-4" />
              <span>续费数据加载失败，请刷新重试。</span>
            </div>
          ) : filteredRows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {hasActiveFilters ? "当前筛选条件下暂无续费记录。" : "暂无已提交的成交合同进入续费中心。"}
            </p>
          ) : (
            <div className="w-full overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="whitespace-nowrap text-xs">月份</TableHead>
                    <TableHead className="w-[260px] max-w-[260px] whitespace-normal text-xs">客户名称 / 网址</TableHead>
                    <TableHead className="whitespace-nowrap text-xs">运营承接部门</TableHead>
                    <TableHead className="whitespace-nowrap text-xs">预计续费时间 / 倒计时</TableHead>
                    <TableHead className="whitespace-nowrap text-xs">签单人/跟进人</TableHead>
                    <TableHead className="whitespace-nowrap text-xs">合作模式 / 续费平台</TableHead>
                    <TableHead className="whitespace-nowrap text-xs">是否首次续费</TableHead>
                    <TableHead className="whitespace-nowrap text-right text-xs">上期金额 / 续费币种</TableHead>
                    {showAllColumns && (
                      <>
                        <TableHead className="whitespace-nowrap text-xs">帐户币种</TableHead>
                        <TableHead className="whitespace-nowrap text-xs">第一次合作时间</TableHead>
                        <TableHead className="whitespace-nowrap text-xs">上一次合作时间</TableHead>
                        <TableHead className="whitespace-nowrap text-right text-xs">非季度客户消耗(USD)</TableHead>
                        <TableHead className="whitespace-nowrap text-xs">广告账户结算方式</TableHead>
                      </>
                    )}
                    <TableHead className="whitespace-nowrap text-xs">续费判断 / 进度</TableHead>
                    {showAllColumns && (
                      <>
                        <TableHead className="min-w-[160px] text-xs">签单人情况说明</TableHead>
                        <TableHead className="min-w-[160px] text-xs">合同跟进</TableHead>
                      </>
                    )}
                    <TableHead className="whitespace-nowrap text-right text-xs">实收到账</TableHead>
                    <TableHead className="whitespace-nowrap text-right text-xs">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredRows.map(row => {
                    const statusMeta = RENEWAL_STATUS_META[row.renewalStatus] ?? RENEWAL_STATUS_META.pending
                    const platforms = formatRenewalPlatforms(row.services)
                    const milestone = resolveReminderMilestone(row.daysToRenewal, row.renewalStatus)
                    const lastAmountNum = row.lastCooperationAmount ? Number(row.lastCooperationAmount.replace(/,/g, "")) : null
                    return (
                      <TableRow key={row.leadId} className={`text-sm ${statusMeta.rowClass}`}>
                        <TableCell className="whitespace-nowrap font-medium">
                          {row.month || <span className="text-xs text-muted-foreground">待补日期</span>}
                        </TableCell>
                        <TableCell className="w-[260px] max-w-[260px] whitespace-normal break-words align-top">
                          <div className="space-y-0.5">
                            <button
                              type="button"
                              onClick={() => setEditingRow(row)}
                              className="text-left font-semibold leading-snug text-foreground break-words transition-colors hover:text-primary hover:underline"
                            >
                              {row.companyName}
                            </button>
                            {row.contractNumber && (
                              <p className="text-xs text-muted-foreground break-all">合同号：{row.contractNumber}</p>
                            )}
                            {row.website && row.website !== "暂无网站" && (
                              <a
                                href={row.website.startsWith("http") ? row.website : `https://${row.website}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex max-w-full items-center gap-1 text-xs text-primary hover:underline break-all"
                              >
                                <span className="truncate">{row.website.replace(/^https?:\/\//i, "")}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          {row.opsDepartments.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {row.opsDepartments.map(dept => (
                                <Badge key={dept.id} variant="outline" className="text-xs font-normal">
                                  <Building2 className="mr-1 h-3 w-3 text-muted-foreground" />
                                  {dept.name}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">未分配</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div className="space-y-1">
                            <p className="font-medium">{row.expectedRenewalDate || "未设置"}</p>
                            <p className={`text-xs ${
                              row.daysToRenewal !== null && row.daysToRenewal !== undefined && row.daysToRenewal <= 7 && !statusMeta.stopsReminder
                                ? "font-semibold text-destructive"
                                : "text-muted-foreground"
                            }`}>
                              {formatDaysToRenewalLabel(row)}
                            </p>
                            {!row.expectedRenewalDate && row.canEdit && row.serviceStartsOn && (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {([
                                  [3, "+3月"],
                                  [6, "+6月"],
                                  [12, "+12月"],
                                ] as const).map(([months, label]) => (
                                  <Button
                                    key={months}
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-5 px-1.5 text-[10px]"
                                    disabled={quickSavingLeadId === row.leadId}
                                    onClick={() => void handleQuickSetRenewalDate(row, months)}
                                  >
                                    {label}
                                  </Button>
                                ))}
                              </div>
                            )}
                            {milestone.hitToday !== null && (
                              <Badge variant="outline" className="border-amber-400 bg-amber-50 text-[10px] text-amber-800">
                                <Bell className="mr-1 h-2.5 w-2.5" />今日触发 {milestone.hitToday} 天提醒
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-medium">
                          {row.salesOwnerName || "未分配"}
                        </TableCell>
                        <TableCell className="min-w-[160px]">
                          <p className="text-xs font-medium">{formatCooperationModeLabel(row.cooperationMode)}</p>
                          {platforms.length > 0 ? (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {platforms.slice(0, showAllColumns ? 12 : 3).map(p => (
                                <Badge key={p} variant="secondary" className="text-[10px] font-normal">{p}</Badge>
                              ))}
                              {!showAllColumns && platforms.length > 3 && (
                                <Badge variant="secondary" className="text-[10px] font-normal">+{platforms.length - 3}</Badge>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant={row.isFirstRenewal ? "default" : "outline"} className="text-xs">
                            {row.isFirstRenewal ? "是" : "否"}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          <p className="font-semibold">
                            {lastAmountNum !== null && Number.isFinite(lastAmountNum)
                              ? formatMoneyDisplay(lastAmountNum, row.renewalCurrency)
                              : "—"}
                          </p>
                          <p className="text-[11px] text-muted-foreground">{row.renewalCurrency || "—"}</p>
                        </TableCell>
                        {showAllColumns && (
                          <>
                            <TableCell className="whitespace-nowrap text-xs">{row.accountCurrency || "—"}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs">{row.firstCooperationDate || "—"}</TableCell>
                            <TableCell className="whitespace-nowrap text-xs">
                              {row.serviceStartsOn || row.serviceEndsOn
                                ? `${row.serviceStartsOn || "?"} ~ ${row.serviceEndsOn || "?"}`
                                : "—"}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right text-xs">
                              {row.nonQuarterlySpendUsd !== null && row.nonQuarterlySpendUsd !== undefined
                                ? formatMoneyDisplay(Number(row.nonQuarterlySpendUsd), "USD")
                                : "—"}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-xs">
                              {row.adAccountSettlementMethod || "—"}
                            </TableCell>
                          </>
                        )}
                        <TableCell className="whitespace-nowrap">
                          <div className="space-y-1">
                            <Badge variant="outline" className={`text-xs ${statusMeta.badgeClass}`}>
                              {statusMeta.label}
                            </Badge>
                            {row.renewalStatus === "renewed" && (
                              <p className="text-[11px] text-emerald-700">
                                {row.judgmentSource === "auto_contract" ? "续约单到账自动判定" : "人工核销"}
                              </p>
                            )}
                            {row.renewalStatus !== "renewed" && row.linkedRenewalLeadId && (
                              <p className="text-[11px] text-blue-700">
                                {row.linkedRenewalSubmitted
                                  ? `续约单 ${row.linkedRenewalContractNumber || ""} 已提交，待财务到账`
                                  : "续约草稿已创建"}
                              </p>
                            )}
                          </div>
                        </TableCell>
                        {showAllColumns && (
                          <>
                            <TableCell className="max-w-[200px] whitespace-pre-wrap break-words text-xs">
                              {row.salesNote || "—"}
                            </TableCell>
                            <TableCell className="max-w-[200px] whitespace-pre-wrap break-words text-xs">
                              {row.contractFollowup || "—"}
                            </TableCell>
                          </>
                        )}
                        <TableCell className="whitespace-nowrap text-right text-xs">
                          {row.receivedAmount !== null && row.receivedAmount !== undefined ? (
                            <div>
                              <p className="font-semibold text-emerald-700">
                                {formatMoneyDisplay(Number(row.receivedAmount), row.receivedCurrency || row.renewalCurrency)}
                              </p>
                              {row.receivedAt && <p className="text-muted-foreground">{row.receivedAt}</p>}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          <Button type="button" size="sm" variant="outline" onClick={() => setEditingRow(row)}>
                            {row.canEdit ? "跟进 / 判断" : "查看"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {editingRow && (
        <RenewalDetailSheet
          row={editingRow}
          canManageContracts={Boolean(workspace?.canManageContracts)}
          onClose={() => setEditingRow(null)}
          onSaved={() => {
            setEditingRow(null)
            setRefreshTick(v => v + 1)
          }}
          onCreateRenewal={() => void handleCreateRenewalContract(editingRow)}
        />
      )}

      {renewalDialogTarget && (
        <DealContractSubmissionDialog
          key={renewalDialogTarget.leadId}
          leadId={renewalDialogTarget.leadId}
          companyName={renewalDialogTarget.companyName}
          salesperson={renewalDialogTarget.salesperson}
          open
          onOpenChange={open => {
            if (!open) {
              setRenewalDialogTarget(null)
              setRefreshTick(v => v + 1)
            }
          }}
          onConfirmed={() => setRefreshTick(v => v + 1)}
        />
      )}
    </div>
  )
}

function RenewalDetailSheet({
  row,
  canManageContracts,
  onClose,
  onSaved,
  onCreateRenewal,
}: {
  row: RenewalCenterRow
  canManageContracts: boolean
  onClose: () => void
  onSaved: () => void
  onCreateRenewal: () => void
}) {
  const [expectedRenewalDate, setExpectedRenewalDate] = useState(row.expectedRenewalDate ?? "")
  const [accountCurrency, setAccountCurrency] = useState(row.accountCurrency ?? "")
  const [nonQuarterlySpendUsd, setNonQuarterlySpendUsd] = useState(
    row.nonQuarterlySpendUsd !== null && row.nonQuarterlySpendUsd !== undefined ? String(row.nonQuarterlySpendUsd) : "",
  )
  const [adAccountSettlementMethod, setAdAccountSettlementMethod] = useState(row.adAccountSettlementMethod ?? "")
  const [renewalStatus, setRenewalStatus] = useState<RenewalStatus>(row.renewalStatus)
  const [salesNote, setSalesNote] = useState(row.salesNote ?? "")
  const [contractFollowup, setContractFollowup] = useState(row.contractFollowup ?? "")
  const [lostReason, setLostReason] = useState(row.lostReason ?? "")
  const [lostOn, setLostOn] = useState(row.lostOn ?? "")
  const [receivedAmount, setReceivedAmount] = useState(
    row.receivedAmount !== null && row.receivedAmount !== undefined ? String(row.receivedAmount) : "",
  )
  const [receivedCurrency, setReceivedCurrency] = useState(row.receivedCurrency ?? row.renewalCurrency ?? "")
  const [receivedAt, setReceivedAt] = useState(row.receivedAt ?? "")
  const [saving, setSaving] = useState(false)

  const platforms = formatRenewalPlatforms(row.services)
  const editable = row.canEdit && !saving
  const autoClosed = row.linkedRenewalFinanceConfirmed

  async function handleSave() {
    if (!editable) return
    if (renewalStatus === "lost" && !/^\d{4}-\d{2}-\d{2}$/.test(lostOn.trim())) {
      toast.error("请填写失效日期", { description: "标成不再续费时要写客户实际停止合作的日期，没有这一天不能保存，也不会推给运营系统。" })
      return
    }
    setSaving(true)
    try {
      await saveRenewalRecord(row.leadId, {
        expectedRenewalDate: expectedRenewalDate.trim() || null,
        accountCurrency: accountCurrency || null,
        nonQuarterlySpendUsd: nonQuarterlySpendUsd.trim() || null,
        adAccountSettlementMethod: adAccountSettlementMethod || null,
        renewalStatus,
        salesNote: salesNote.trim() || null,
        contractFollowup: contractFollowup.trim() || null,
        lostReason: renewalStatus === "lost" ? lostReason.trim() || null : null,
        lostOn: renewalStatus === "lost" ? lostOn.trim() : null,
        ...(canManageContracts
          ? {
              receivedAmount: receivedAmount.trim() || null,
              receivedCurrency: receivedCurrency || null,
              receivedAt: receivedAt.trim() || null,
            }
          : {}),
      })
      toast.success("续费跟进已保存")
      onSaved()
    } catch (error) {
      const msg = String((error as { message?: string })?.message ?? "")
      toast.error("保存失败", {
        description: msg.includes("manual_renewal_close")
          ? "仅合同管理员可手动核销为「已续费（已到账）」，正常续费请走「发起续约合同」并由财务确认到账。"
          : msg.includes("lost_on")
            ? "标成不再续费时要填写失效日期。"
            : "请检查日期或金额格式后重试。",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={open => { if (!open && !saving) onClose() }}>
      <SheetContent className="flex w-full flex-col sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{row.companyName}</SheetTitle>
          <SheetDescription>
            合同号：{row.contractNumber || "未填写"} · 销售：{row.salesOwnerName || "未分配"} ·{" "}
            {row.isFirstRenewal ? "首次续费客户" : "老客户续费"}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto py-4 pr-1">
          <div className="rounded-lg border bg-muted/30 p-3 text-xs">
            <p className="mb-2 font-semibold text-foreground">合同自动带出信息（只读）</p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <div>
                <dt className="text-muted-foreground">运营承接部门</dt>
                <dd className="mt-0.5 font-medium">
                  {row.opsDepartments.length > 0 ? row.opsDepartments.map(d => d.name).join("、") : "未分配"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">合作模式</dt>
                <dd className="mt-0.5 font-medium">{formatCooperationModeLabel(row.cooperationMode)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">第一次合作时间</dt>
                <dd className="mt-0.5 font-medium">{row.firstCooperationDate || "—"}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">上一次合作时间</dt>
                <dd className="mt-0.5 font-medium">
                  {row.serviceStartsOn || row.serviceEndsOn
                    ? `${row.serviceStartsOn || "?"} ~ ${row.serviceEndsOn || "?"}`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">上一次合作金额 / 续费币种</dt>
                <dd className="mt-0.5 font-medium">
                  {row.lastCooperationAmount ? `${row.lastCooperationAmount} ${row.renewalCurrency || ""}` : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">续费平台</dt>
                <dd className="mt-0.5 font-medium">{platforms.length > 0 ? platforms.join("、") : "—"}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted-foreground">客户网址</dt>
                <dd className="mt-0.5 font-medium break-all">{row.website || "—"}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-lg border p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">双轨续费闭环</p>
                <p className="text-xs text-muted-foreground">
                  {autoClosed
                    ? `已由续约合同（${row.linkedRenewalContractNumber || "已关联"}）财务确认到账自动判定为「已续费」，后续倒计时提醒已停止。`
                    : row.linkedRenewalLeadId
                      ? `已创建续约合同（${row.linkedRenewalContractNumber || "待填编号"}），等待财务确认到账后自动闭环。`
                      : "客户确定续约后，可直接点右侧按钮创建续约合同；财务确认到账后系统自动闭环并停发提醒。"}
                </p>
              </div>
              {row.canEdit && !autoClosed && !row.linkedRenewalLeadId && (
                <Button type="button" size="sm" variant="default" onClick={onCreateRenewal}>
                  <FilePlus2 className="mr-1.5 h-4 w-4" />
                  发起续约合同
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="renewal-expected-date">预计续费时间</Label>
              <Input
                id="renewal-expected-date"
                type="date"
                disabled={!editable}
                value={expectedRenewalDate}
                onChange={e => setExpectedRenewalDate(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                默认取合同服务结束日期，用于触发 45~1 天倒计时提醒。
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="renewal-status">签单商务跟进进度 / 续费判断</Label>
              <Select
                disabled={!editable || autoClosed}
                value={renewalStatus}
                onValueChange={v => setRenewalStatus(v as RenewalStatus)}
              >
                <SelectTrigger id="renewal-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(RENEWAL_STATUS_META) as RenewalStatus[]).map(key => (
                    <SelectItem
                      key={key}
                      value={key}
                      disabled={key === "renewed" && !canManageContracts && row.renewalStatus !== "renewed"}
                    >
                      {RENEWAL_STATUS_META[key].label}
                      {key === "renewed" && !canManageContracts && row.renewalStatus !== "renewed" ? "（续约到账自动闭环）" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="renewal-account-currency">帐户币种</Label>
              <Select
                disabled={!editable}
                value={accountCurrency || "__empty__"}
                onValueChange={v => setAccountCurrency(v === "__empty__" ? "" : v)}
              >
                <SelectTrigger id="renewal-account-currency">
                  <SelectValue placeholder="请选择" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__empty__">未设置</SelectItem>
                  <SelectItem value="CNY">CNY</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="renewal-settlement">广告账户结算方式</Label>
              <Select
                disabled={!editable}
                value={adAccountSettlementMethod || "__empty__"}
                onValueChange={v => setAdAccountSettlementMethod(v === "__empty__" ? "" : v)}
              >
                <SelectTrigger id="renewal-settlement">
                  <SelectValue placeholder="请选择" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__empty__">未设置</SelectItem>
                  {AD_SETTLEMENT_METHOD_OPTIONS.map(opt => (
                    <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="renewal-non-quarterly-spend">非季度合作客户消耗 (USD)</Label>
              <Input
                id="renewal-non-quarterly-spend"
                type="text"
                inputMode="decimal"
                disabled={!editable}
                placeholder="例如 15000.00"
                value={nonQuarterlySpendUsd}
                onChange={e => setNonQuarterlySpendUsd(e.target.value)}
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="renewal-sales-note">签单人情况说明</Label>
              <Textarea
                id="renewal-sales-note"
                rows={3}
                disabled={!editable}
                placeholder="记录客户续费意向、投放反馈、风险点等"
                value={salesNote}
                onChange={e => setSalesNote(e.target.value)}
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="renewal-contract-followup">合同跟进</Label>
              <Textarea
                id="renewal-contract-followup"
                rows={3}
                disabled={!editable}
                placeholder="例如：3.20 已发续费确认单；3.23 合同已盖章预计本周付款"
                value={contractFollowup}
                onChange={e => setContractFollowup(e.target.value)}
              />
            </div>

            {renewalStatus === "lost" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="renewal-lost-on">失效日期 <span className="text-destructive">*</span></Label>
                  <Input
                    id="renewal-lost-on"
                    type="date"
                    disabled={!editable}
                    required
                    value={lostOn}
                    onChange={e => setLostOn(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="renewal-lost-reason">失效 / 不续费原因</Label>
                  <Textarea
                    id="renewal-lost-reason"
                    rows={2}
                    disabled={!editable}
                    placeholder="填写客户不再续费的主要原因"
                    value={lostReason}
                    onChange={e => setLostReason(e.target.value)}
                  />
                </div>
              </>
            )}
          </div>

          <div className="rounded-lg border p-3 space-y-3">
            <p className="text-xs font-semibold text-foreground">
              实收到账信息（续约单财务确认后自动回填{canManageContracts ? "，管理员可兜底核销" : ""}）
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="renewal-received-amount" className="text-xs">到账金额</Label>
                <Input
                  id="renewal-received-amount"
                  type="text"
                  inputMode="decimal"
                  disabled={!editable || !canManageContracts || autoClosed}
                  value={receivedAmount}
                  onChange={e => setReceivedAmount(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="renewal-received-currency" className="text-xs">币种</Label>
                <Select
                  disabled={!editable || !canManageContracts || autoClosed}
                  value={receivedCurrency || "__empty__"}
                  onValueChange={v => setReceivedCurrency(v === "__empty__" ? "" : v)}
                >
                  <SelectTrigger id="renewal-received-currency">
                    <SelectValue placeholder="未设置" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__empty__">未设置</SelectItem>
                    <SelectItem value="CNY">CNY</SelectItem>
                    <SelectItem value="USD">USD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="renewal-received-at" className="text-xs">到账时间</Label>
                <Input
                  id="renewal-received-at"
                  type="date"
                  disabled={!editable || !canManageContracts || autoClosed}
                  value={receivedAt}
                  onChange={e => setReceivedAt(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>

        <SheetFooter className="border-t pt-3">
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>关闭</Button>
          {row.canEdit && (
            <Button type="button" disabled={saving} onClick={() => void handleSave()}>
              {saving ? "保存中…" : "保存跟进"}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
