import { createHash } from "node:crypto"

const COOPERATION_MODE_LABELS: Record<string, string> = {
  fixed_quarter: "固定季度服务费",
  spend_ratio: "消耗比例服务费",
  base_bonus: "基础服务费+激励奖金",
}

export type RenewalReminderTarget = {
  leadId: string
  recipientId: string
  recipientName: string | null
  feishuOpenId: string | null
  companyName: string
  contractNumber: string | null
  cooperationMode: string | null
  lastAmount: string | null
  renewalCurrency: string | null
  targetEndDate: string
  milestoneDays: number
  renewalStatus: string
  opsDepartmentNames: string[]
  existingLogId: string | null
  inAppNotificationId: string | null
  existingFeishuStatus: string | null
}

function cooperationLabel(code: string | null | undefined): string {
  if (!code) return "—"
  return COOPERATION_MODE_LABELS[code] ?? code
}

export function buildRenewalDedupeKey(leadId: string, targetEndDate: string, milestoneDays: number): string {
  return `renewal:${leadId}:${targetEndDate}:${milestoneDays}`
}

/** 飞书消息接口 uuid 限制 50 字符以内，基于去重键生成稳定短 UUID 格式。 */
export function buildFeishuDedupeUuid(dedupeKey: string): string {
  const hex = createHash("sha256").update(dedupeKey).digest("hex").slice(0, 32)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function formatInAppRenewalNotification(target: RenewalReminderTarget): {
  title: string
  body: string
  linkPath: string
} {
  const urgentTag = target.milestoneDays <= 7 ? "【紧急】" : ""
  const deptText = target.opsDepartmentNames.length > 0 ? target.opsDepartmentNames.join("、") : "未分配"
  const amountText = target.lastAmount
    ? `${target.lastAmount} ${target.renewalCurrency || ""}`.trim()
    : "未填写"

  const title = `${urgentTag}续费提醒：${target.companyName} 还有 ${target.milestoneDays} 天到期`
  const body = [
    `预计续费时间：${target.targetEndDate}（剩余 ${target.milestoneDays} 天）`,
    `运营承接部门：${deptText}`,
    `合同编号：${target.contractNumber || "未填写"} · 上期金额：${amountText}`,
    `请及时联系客户推进续费并在续费中心更新跟进进度。`,
  ].join("\n")

  return {
    title,
    body,
    linkPath: `/renewals?lead=${encodeURIComponent(target.leadId)}`,
  }
}

export function buildRenewalReminderCard(target: RenewalReminderTarget, appPublicUrl: string) {
  const isUrgent = target.milestoneDays <= 7
  const baseUrl = appPublicUrl.replace(/\/+$/, "")
  const detailUrl = `${baseUrl}/renewals?lead=${encodeURIComponent(target.leadId)}`
  const deptText = target.opsDepartmentNames.length > 0 ? target.opsDepartmentNames.join("、") : "未分配"
  const amountText = target.lastAmount
    ? `${target.lastAmount} ${target.renewalCurrency || ""}`.trim()
    : "未填写"

  return {
    schema: "2.0",
    config: {
      wide_screen_mode: true,
    },
    header: {
      template: isUrgent ? "red" : "orange",
      title: {
        tag: "plain_text",
        content: isUrgent
          ? `【紧急续费提醒】距到期仅剩 ${target.milestoneDays} 天`
          : `【客户续费提醒】距到期还有 ${target.milestoneDays} 天`,
      },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: [
            `**客户名称**：${target.companyName}`,
            `**预计续费时间**：${target.targetEndDate}（剩余 **${target.milestoneDays}** 天）`,
            `**运营承接部门**：${deptText}`,
            `**合作模式**：${cooperationLabel(target.cooperationMode)}`,
            `**合同编号**：${target.contractNumber || "未填写"}`,
            `**上期合作金额**：${amountText}`,
          ].join("\n"),
        },
        {
          tag: "note",
          elements: [
            {
              tag: "plain_text",
              content: "提醒节点：到期前 45/30/20/15/7/6/5/4/3/2/1 天。续约单经财务确认到账或标记失效后将自动停止提醒。",
            },
          ],
        },
        {
          tag: "action",
          actions: [
            {
              tag: "button",
              type: isUrgent ? "danger" : "primary",
              text: {
                tag: "plain_text",
                content: "前往续费中心跟进",
              },
              url: detailUrl,
            },
          ],
        },
      ],
    },
  }
}
