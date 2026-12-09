import assert from "node:assert/strict"
import test from "node:test"
import {
  RENEWAL_REMINDER_MILESTONES,
  buildRenewalDashboardSummary,
  filterRenewalRows,
  formatRenewalPlatforms,
  resolveReminderMilestone,
} from "../../lib/services/renewal-logic.ts"
import {
  buildFeishuDedupeUuid,
  buildRenewalDedupeKey,
  buildRenewalReminderCard,
  formatInAppRenewalNotification,
} from "../../lib/feishu/renewal-reminder.ts"

test("hits exact 11 reminder milestones and stops when renewed or lost", () => {
  assert.deepEqual([...RENEWAL_REMINDER_MILESTONES], [45, 30, 20, 15, 7, 6, 5, 4, 3, 2, 1])

  for (const day of [45, 30, 20, 15, 7, 6, 5, 4, 3, 2, 1]) {
    assert.equal(resolveReminderMilestone(day, "following").hitToday, day)
  }
  for (const nonHit of [60, 44, 31, 14, 8, 0, -1]) {
    assert.equal(resolveReminderMilestone(nonHit, "following").hitToday, null)
  }

  // Renewed or lost stops all reminders even on exact milestone day
  assert.equal(resolveReminderMilestone(7, "renewed").hitToday, null)
  assert.equal(resolveReminderMilestone(1, "lost").hitToday, null)
})

test("filters renewal rows by ops department and computes renewal summary", () => {
  const rows = [
    {
      leadId: "r-1",
      rootLeadId: "r-1",
      companyName: "金旭日新能源",
      contractKind: "initial",
      isFirstRenewal: true,
      lastCooperationAmount: "260000",
      renewalCurrency: "CNY",
      expectedRenewalDate: "2026-12-16",
      month: "2026-12",
      daysToRenewal: 7,
      salesOwnerName: "Lisa",
      services: { performance: ["google", "meta"], seo: ["seo"] },
      renewalStatus: "following",
      judgmentSource: "manual",
      opsDepartments: [{ id: "ops-b2b", name: "B2B运营部" }],
      linkedRenewalSubmitted: false,
      linkedRenewalFinanceConfirmed: false,
      canEdit: true,
    },
    {
      leadId: "r-2",
      rootLeadId: "r-2",
      companyName: "创腾科技",
      contractKind: "renewal",
      isFirstRenewal: false,
      lastCooperationAmount: "18000",
      renewalCurrency: "USD",
      receivedAmount: 18000,
      receivedCurrency: "USD",
      expectedRenewalDate: "2026-12-20",
      month: "2026-12",
      daysToRenewal: 11,
      salesOwnerName: "Linda",
      services: { performance: ["google"] },
      renewalStatus: "renewed",
      judgmentSource: "auto_contract",
      opsDepartments: [{ id: "ops-b2c", name: "B2C运营部" }],
      linkedRenewalSubmitted: true,
      linkedRenewalFinanceConfirmed: true,
      canEdit: true,
    },
  ]

  assert.deepEqual(formatRenewalPlatforms(rows[0].services), ["Google", "Meta", "SEO营销服务"])

  const b2bOnly = filterRenewalRows(rows, {
    search: "",
    timeWindow: "45d",
    month: "all",
    opsDepartmentId: "ops-b2b",
    salesOwner: "all",
    status: "all",
    firstRenewalOnly: "all",
  })
  assert.deepEqual(b2bOnly.map(r => r.leadId), ["r-1"])

  const summary = buildRenewalDashboardSummary(rows)
  assert.equal(summary.total, 2)
  assert.equal(summary.dueWithin45Days, 1)
  assert.equal(summary.dueWithin7Days, 1)
  assert.equal(summary.renewedCount, 1)
  assert.equal(summary.expectedCny, 260000)
  assert.equal(summary.receivedUsd, 18000)
})

test("formats in-app and Feishu renewal notifications with deterministic dedupe key", () => {
  const target = {
    leadId: "11111111-2222-3333-4444-555555555555",
    recipientId: "sales-1",
    recipientName: "Lisa",
    feishuOpenId: "ou_123",
    companyName: "金旭日新能源",
    contractNumber: "IW-2026-088",
    cooperationMode: "fixed_quarter",
    lastAmount: "260000",
    renewalCurrency: "CNY",
    targetEndDate: "2026-12-16",
    milestoneDays: 7,
    renewalStatus: "following",
    opsDepartmentNames: ["B2B运营部"],
    existingLogId: null,
    inAppNotificationId: null,
    existingFeishuStatus: null,
  }

  const key = buildRenewalDedupeKey(target.leadId, target.targetEndDate, target.milestoneDays)
  assert.equal(key, "renewal:11111111-2222-3333-4444-555555555555:2026-12-16:7")
  assert.equal(buildFeishuDedupeUuid(key).length, 36)
  assert.equal(buildFeishuDedupeUuid(key), buildFeishuDedupeUuid(key))

  const inApp = formatInAppRenewalNotification(target)
  assert.match(inApp.title, /【紧急】.*金旭日新能源.*7 天/)
  assert.equal(inApp.linkPath, "/renewals?lead=11111111-2222-3333-4444-555555555555")

  const card = buildRenewalReminderCard(target, "https://sell.iwishweb.com/")
  assert.equal(card.header.template, "red")
  assert.equal(card.body.elements[2].actions[0].url, "https://sell.iwishweb.com/renewals?lead=11111111-2222-3333-4444-555555555555")
})
