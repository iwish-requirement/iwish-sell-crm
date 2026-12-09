"use client"

import { Fragment, useMemo, useState } from "react"
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { AlertTriangle, Boxes, Building2, CheckCircle2, Clock3, Wallet } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { AllocationRow } from "@/lib/services/department-allocation"
import {
  buildAllocationDepartmentPeriodMatrix,
  collectAllocationYears,
  formatMoneyDisplay,
  type AllocationDashboardStats,
  type AllocationMatrixGranularity,
} from "@/lib/services/allocation-analytics"

type Props = {
  stats: AllocationDashboardStats
  matrixSourceRows: AllocationRow[]
  selectedDepartmentId: string
  onSelectDepartment: (departmentId: string) => void
  selectedMonth: string
  onSelectMonth: (month: string) => void
  selectedQuarter: string
  onSelectQuarter: (quarter: string) => void
  selectedSalesperson: string
  onSelectSalesperson: (salesperson: string) => void
}

export function AllocationDashboard({
  stats,
  matrixSourceRows,
  selectedDepartmentId,
  onSelectDepartment,
  selectedMonth,
  onSelectMonth,
  selectedQuarter,
  onSelectQuarter,
  selectedSalesperson,
}: Props) {
  const yearOptions = useMemo(() => collectAllocationYears(matrixSourceRows), [matrixSourceRows])
  const defaultYear = yearOptions[0] ?? String(new Date().getFullYear())
  const [selectedYear, setSelectedYear] = useState<string>("")
  const activeYear = selectedYear && yearOptions.includes(selectedYear) ? selectedYear : defaultYear
  const [granularity, setGranularity] = useState<AllocationMatrixGranularity>("quarter")
  const [trendMode, setTrendMode] = useState<"count" | "cny" | "usd">("count")

  const matrix = useMemo(
    () =>
      buildAllocationDepartmentPeriodMatrix(matrixSourceRows, {
        year: activeYear,
        granularity,
      }),
    [matrixSourceRows, activeYear, granularity],
  )

  const cny = stats.currencyTotals.find(item => item.currency === "CNY")
  const usd = stats.currencyTotals.find(item => item.currency === "USD")
  const otherCurrencies = stats.currencyTotals.filter(item => item.currency !== "CNY" && item.currency !== "USD")

  function handlePeriodHeaderClick(periodKey: string) {
    if (granularity === "quarter") {
      onSelectMonth("all")
      onSelectQuarter(selectedQuarter === periodKey ? "all" : periodKey)
    } else {
      onSelectQuarter("all")
      onSelectMonth(selectedMonth === periodKey ? "all" : periodKey)
    }
  }

  function handleDeptPeriodClick(departmentId: string, periodKey?: string) {
    if (!periodKey) {
      onSelectDepartment(selectedDepartmentId === departmentId ? "all" : departmentId)
      return
    }
    const isSameDept = selectedDepartmentId === departmentId
    const isSamePeriod =
      granularity === "quarter" ? selectedQuarter === periodKey : selectedMonth === periodKey
    if (isSameDept && isSamePeriod) {
      onSelectDepartment("all")
      onSelectQuarter("all")
      onSelectMonth("all")
      return
    }
    onSelectDepartment(departmentId)
    if (granularity === "quarter") {
      onSelectMonth("all")
      onSelectQuarter(periodKey)
    } else {
      onSelectQuarter("all")
      onSelectMonth(periodKey)
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">当前范围合同数</CardTitle>
            <Boxes className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{stats.total}</p>
            {stats.missingSignedDateCount > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">其中 {stats.missingSignedDateCount} 单未填合同时间</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">待分配部门</CardTitle>
            <Clock3 className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-600">{stats.pendingAllocation}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              待运营收单 {stats.awaitingOps} · 已收单 {stats.opsReceived}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">人员已确认</CardTitle>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-emerald-600">{stats.staffingConfirmed}</p>
            {stats.deliveryIssue > 0 ? (
              <p className="mt-1 flex items-center gap-1 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                送单异常 {stats.deliveryIssue}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">暂无送单异常</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">合同基础服务费</CardTitle>
            <Wallet className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent className="space-y-1">
            {cny && cny.baseFeeCount > 0 && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">CNY ({cny.baseFeeCount}单)</span>
                <span className="text-base font-bold">{formatMoneyDisplay(cny.baseFeeTotal, "CNY")}</span>
              </div>
            )}
            {usd && usd.baseFeeCount > 0 && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">USD ({usd.baseFeeCount}单)</span>
                <span className="text-base font-bold">{formatMoneyDisplay(usd.baseFeeTotal, "USD")}</span>
              </div>
            )}
            {otherCurrencies.filter(item => item.baseFeeCount > 0).map(item => (
              <div key={item.currency} className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">{item.currency} ({item.baseFeeCount}单)</span>
                <span className="text-base font-bold">{formatMoneyDisplay(item.baseFeeTotal, item.currency)}</span>
              </div>
            ))}
            {stats.currencyTotals.every(item => item.baseFeeCount === 0) && (
              <p className="text-sm text-muted-foreground">暂无金额数据</p>
            )}
            {stats.missingBaseFeeCount > 0 && (
              <p className="text-[11px] text-muted-foreground">{stats.missingBaseFeeCount} 单未填写金额</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-xs font-semibold text-muted-foreground">财务已确认到账</CardTitle>
            <Wallet className="h-4 w-4 text-emerald-600" />
          </CardHeader>
          <CardContent className="space-y-1">
            {cny && cny.receivedCount > 0 && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">CNY ({cny.receivedCount}单)</span>
                <span className="text-base font-bold text-emerald-700">{formatMoneyDisplay(cny.receivedTotal, "CNY")}</span>
              </div>
            )}
            {usd && usd.receivedCount > 0 && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">USD ({usd.receivedCount}单)</span>
                <span className="text-base font-bold text-emerald-700">{formatMoneyDisplay(usd.receivedTotal, "USD")}</span>
              </div>
            )}
            {otherCurrencies.filter(item => item.receivedCount > 0).map(item => (
              <div key={item.currency} className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-muted-foreground">{item.currency} ({item.receivedCount}单)</span>
                <span className="text-base font-bold text-emerald-700">{formatMoneyDisplay(item.receivedTotal, item.currency)}</span>
              </div>
            ))}
            {stats.currencyTotals.every(item => item.receivedCount === 0) && (
              <p className="text-sm text-muted-foreground">待财务确认到账</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-base font-bold">
              {activeYear}年新客户分配情况
              {selectedSalesperson !== "all" && (
                <Badge variant="secondary" className="ml-2 text-xs font-normal">
                  销售：{selectedSalesperson === "__unassigned__" ? "未指定" : selectedSalesperson}
                </Badge>
              )}
            </CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              按合同签订时间统计各承接部门分配数量；点击部门或季度可联动筛选下方明细
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border p-0.5">
              <Button
                type="button"
                size="sm"
                variant={granularity === "quarter" ? "default" : "ghost"}
                className="h-7 px-3 text-xs"
                onClick={() => setGranularity("quarter")}
              >
                按季度
              </Button>
              <Button
                type="button"
                size="sm"
                variant={granularity === "month" ? "default" : "ghost"}
                className="h-7 px-3 text-xs"
                onClick={() => setGranularity("month")}
              >
                按月份
              </Button>
            </div>

            <Select value={activeYear} onValueChange={setSelectedYear}>
              <SelectTrigger className="h-8 w-[104px] text-xs" aria-label="统计年份">
                <SelectValue placeholder="年份" />
              </SelectTrigger>
              <SelectContent>
                {(yearOptions.length > 0 ? yearOptions : [activeYear]).map(year => (
                  <SelectItem key={year} value={year}>{year}年</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {matrix.rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">{activeYear}年暂无已分配部门的新客户记录</p>
          ) : (
            <div className="w-full overflow-x-auto border-t">
              <Table className="border-collapse text-xs">
                <TableHeader>
                  <TableRow className="bg-muted/50">
                    <TableHead className="border-r text-center font-semibold text-foreground whitespace-nowrap">
                      新客户数量
                    </TableHead>
                    <TableHead
                      rowSpan={2}
                      className="w-[96px] border-r text-center font-semibold text-foreground whitespace-normal leading-tight"
                    >
                      {activeYear}年年度总客户
                    </TableHead>
                    {matrix.periods.map(period => {
                      const active =
                        granularity === "quarter"
                          ? selectedQuarter === period.periodKey
                          : selectedMonth === period.periodKey
                      return (
                        <TableHead
                          key={period.periodKey}
                          colSpan={3}
                          onClick={() => handlePeriodHeaderClick(period.periodKey)}
                          className={`cursor-pointer border-r text-center font-semibold whitespace-nowrap transition-colors last:border-r-0 ${
                            active
                              ? "bg-primary/15 text-primary"
                              : "text-foreground hover:bg-muted"
                          }`}
                        >
                          {period.periodLabel}
                        </TableHead>
                      )
                    })}
                  </TableRow>
                  <TableRow className="bg-muted/30">
                    <TableHead className="border-r text-center font-semibold text-foreground whitespace-nowrap">
                      部门
                    </TableHead>
                    {matrix.periods.map(period => (
                      <Fragment key={`${period.periodKey}-sub`}>
                        <TableHead className="border-r px-2 text-center font-medium text-muted-foreground whitespace-nowrap">
                          Google
                        </TableHead>
                        <TableHead className="border-r px-2 text-center font-medium text-muted-foreground whitespace-nowrap">
                          Facebook
                        </TableHead>
                        <TableHead className="border-r px-2 text-center font-semibold text-foreground whitespace-nowrap last:border-r-0">
                          合计
                        </TableHead>
                      </Fragment>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {matrix.rows.map(row => {
                    const deptActive = selectedDepartmentId === row.departmentId
                    return (
                      <TableRow
                        key={row.departmentId}
                        className={deptActive ? "bg-primary/5" : "hover:bg-muted/30"}
                      >
                        <TableCell
                          className={`cursor-pointer border-r text-center font-medium whitespace-nowrap ${
                            deptActive ? "text-primary font-semibold" : "text-foreground"
                          }`}
                          onClick={() => handleDeptPeriodClick(row.departmentId)}
                        >
                          <span className="inline-flex items-center gap-1">
                            {row.departmentName}
                            {deptActive && <Badge variant="secondary" className="px-1 py-0 text-[10px]">已选</Badge>}
                          </span>
                        </TableCell>
                        <TableCell
                          className="cursor-pointer border-r text-center font-semibold tabular-nums"
                          onClick={() => handleDeptPeriodClick(row.departmentId)}
                        >
                          {row.annualUniqueCustomers}
                        </TableCell>
                        {row.buckets.map(bucket => {
                          const cellActive =
                            deptActive &&
                            (granularity === "quarter"
                              ? selectedQuarter === bucket.periodKey
                              : selectedMonth === bucket.periodKey)
                          const tip = bucket.other > 0
                            ? `Google ${bucket.google} · Facebook ${bucket.facebook} · 其他渠道 ${bucket.other}`
                            : undefined
                          return (
                            <Fragment key={`${row.departmentId}-${bucket.periodKey}`}>
                              <TableCell
                                className={`cursor-pointer border-r px-2 text-center tabular-nums ${
                                  cellActive ? "bg-primary/10" : ""
                                } ${bucket.google === 0 ? "text-muted-foreground/60" : ""}`}
                                onClick={() => handleDeptPeriodClick(row.departmentId, bucket.periodKey)}
                              >
                                {bucket.google}
                              </TableCell>
                              <TableCell
                                className={`cursor-pointer border-r px-2 text-center tabular-nums ${
                                  cellActive ? "bg-primary/10" : ""
                                } ${bucket.facebook === 0 ? "text-muted-foreground/60" : ""}`}
                                onClick={() => handleDeptPeriodClick(row.departmentId, bucket.periodKey)}
                              >
                                {bucket.facebook}
                              </TableCell>
                              <TableCell
                                title={tip}
                                className={`cursor-pointer border-r px-2 text-center font-semibold tabular-nums last:border-r-0 ${
                                  cellActive ? "bg-primary/15 text-primary" : "bg-muted/15"
                                } ${bucket.total === 0 ? "text-muted-foreground/60 font-normal" : ""}`}
                                onClick={() => handleDeptPeriodClick(row.departmentId, bucket.periodKey)}
                              >
                                {bucket.total}
                              </TableCell>
                            </Fragment>
                          )
                        })}
                      </TableRow>
                    )
                  })}

                  <TableRow className="border-t-2 bg-muted/50 font-semibold">
                    <TableCell className="border-r text-center whitespace-nowrap">合计</TableCell>
                    <TableCell className="border-r text-center tabular-nums">
                      {matrix.totals.annualUniqueCustomers}
                    </TableCell>
                    {matrix.totals.buckets.map(bucket => (
                      <Fragment key={`total-${bucket.periodKey}`}>
                        <TableCell className="border-r px-2 text-center tabular-nums">{bucket.google}</TableCell>
                        <TableCell className="border-r px-2 text-center tabular-nums">{bucket.facebook}</TableCell>
                        <TableCell className="border-r bg-muted/60 px-2 text-center tabular-nums last:border-r-0">
                          {bucket.total}
                        </TableCell>
                      </Fragment>
                    ))}
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
            <div>
              <CardTitle className="text-sm font-semibold">按合同月份趋势</CardTitle>
              <p className="text-xs text-muted-foreground">按签订合同时间（signedOn）归月，点击柱条可筛选该月</p>
            </div>
            <div className="flex items-center gap-1">
              <Button type="button" size="sm" variant={trendMode === "count" ? "default" : "outline"}
                onClick={() => setTrendMode("count")}>单量</Button>
              <Button type="button" size="sm" variant={trendMode === "cny" ? "default" : "outline"}
                onClick={() => setTrendMode("cny")}>CNY 金额</Button>
              <Button type="button" size="sm" variant={trendMode === "usd" ? "default" : "outline"}
                onClick={() => setTrendMode("usd")}>USD 金额</Button>
            </div>
          </CardHeader>
          <CardContent>
            {stats.monthlyTrends.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">当前筛选范围内暂无带合同时间的记录</p>
            ) : (
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={stats.monthlyTrends}
                    margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                    onClick={state => {
                      const label = state?.activeLabel
                      if (typeof label === "string" && label) {
                        onSelectQuarter("all")
                        onSelectMonth(selectedMonth === label ? "all" : label)
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="month" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                    <Tooltip
                      formatter={(value, name) => {
                        const num = Number(value ?? 0)
                        const label = String(name ?? "")
                        if (trendMode === "cny") return [formatMoneyDisplay(num, "CNY"), label]
                        if (trendMode === "usd") return [formatMoneyDisplay(num, "USD"), label]
                        return [`${num} 单`, label]
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {trendMode === "count" && (
                      <>
                        <Bar dataKey="dealCount" name="合同单数" fill="#2563eb" radius={[4, 4, 0, 0]} cursor="pointer" />
                        <Bar dataKey="confirmedCount" name="人员已确认" fill="#10b981" radius={[4, 4, 0, 0]} cursor="pointer" />
                      </>
                    )}
                    {trendMode === "cny" && (
                      <>
                        <Bar dataKey="cnyBaseFee" name="CNY 合同金额" fill="#2563eb" radius={[4, 4, 0, 0]} cursor="pointer" />
                        <Bar dataKey="cnyReceived" name="CNY 已到账" fill="#10b981" radius={[4, 4, 0, 0]} cursor="pointer" />
                      </>
                    )}
                    {trendMode === "usd" && (
                      <>
                        <Bar dataKey="usdBaseFee" name="USD 合同金额" fill="#2563eb" radius={[4, 4, 0, 0]} cursor="pointer" />
                        <Bar dataKey="usdReceived" name="USD 已到账" fill="#10b981" radius={[4, 4, 0, 0]} cursor="pointer" />
                      </>
                    )}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <div>
              <CardTitle className="flex items-center gap-1.5 text-sm font-semibold">
                <Building2 className="h-4 w-4 text-muted-foreground" />
                接受部门分布
              </CardTitle>
              <p className="text-xs text-muted-foreground">单笔多部门各计 1 次，点击部门可快速筛选</p>
            </div>
            {selectedDepartmentId !== "all" && (
              <Button type="button" size="sm" variant="ghost" onClick={() => onSelectDepartment("all")}>
                清除部门筛选
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-0">
            {stats.departmentStats.length === 0 ? (
              <p className="px-6 py-10 text-center text-sm text-muted-foreground">暂无已分配的承接部门</p>
            ) : (
              <div className="max-h-60 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">接受部门</TableHead>
                      <TableHead className="text-right text-xs">单量 / 已确认</TableHead>
                      <TableHead className="text-right text-xs">合同金额</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stats.departmentStats.map(dept => {
                      const active = selectedDepartmentId === dept.departmentId
                      return (
                        <TableRow
                          key={dept.departmentId}
                          className={`cursor-pointer text-xs ${active ? "bg-accent" : "hover:bg-muted/50"}`}
                          onClick={() => onSelectDepartment(active ? "all" : dept.departmentId)}
                        >
                          <TableCell className="font-medium">
                            <span className="inline-flex items-center gap-1.5">
                              {dept.departmentName}
                              {active && <Badge variant="secondary" className="text-[10px]">已选</Badge>}
                            </span>
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            {dept.dealCount} / <span className="text-emerald-600">{dept.confirmedCount}</span>
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            {dept.cnyBaseFee === 0 && dept.usdBaseFee === 0 ? (
                              <span className="text-muted-foreground">—</span>
                            ) : (
                              <div className="space-y-0.5">
                                {dept.cnyBaseFee > 0 && <div>{formatMoneyDisplay(dept.cnyBaseFee, "CNY")}</div>}
                                {dept.usdBaseFee > 0 && <div>{formatMoneyDisplay(dept.usdBaseFee, "USD")}</div>}
                              </div>
                            )}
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
      </div>
    </div>
  )
}
