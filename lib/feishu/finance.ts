import { createAdminSupabaseClient } from "@/lib/supabase/admin"
import { sendCardToUser } from "@/lib/feishu/client"

type FinanceCardData = {
  leadId: string
  company: string
  contractNumber?: string | null
  legalName?: string | null
  receivedOn?: string | null
  receivedAmount?: string | null
  currency?: string | null
}

type PendingFinanceCard = FinanceCardData & { id: string; lease: string; openId: string }

const plain = (content: string) => ({ tag: "plain_text", content })

const input = (name: string, label: string, hint: string) => ({
  tag: "input",
  name,
  label: plain(label),
  placeholder: plain(hint),
  required: true,
})

function form(name: "legalName" | "receipt", title: string, fields: object[]) {
  return {
    tag: "form",
    name: `finance_${name}`,
    elements: [
      ...fields,
      {
        tag: "button",
        name: `submit_finance_${name}`,
        text: plain(title),
        type: "primary",
        form_action_type: "submit",
        behaviors: [{ type: "callback", value: { action: "crm_finance_confirm", mode: name } }],
      },
    ],
  }
}

export function buildFinanceCard(card: FinanceCardData) {
  const received = Boolean(card.receivedOn && card.receivedAmount)
  const summary = [
    `合同编号：${card.contractNumber || "未填写"}`,
    card.legalName ? `已确认签署主体：${card.legalName}` : "签署主体待确认",
    received ? `已确认首笔到账：${card.receivedOn} · ${card.receivedAmount} ${card.currency || ""}` : "首笔到账待确认",
  ]
  const elements: object[] = summary.map((content) => ({ tag: "div", text: plain(content) }))
  if (!card.legalName) {
    elements.push(form("legalName", "确认签署主体", [
      input("legalName", "合同签署主体全称", "按合同原件填写"),
    ]))
  }
  if (!received) {
    elements.push(form("receipt", "确认首笔到账", [
      input("receivedOn", "到账日期", "YYYY-MM-DD"),
      input("receivedAmount", "到账金额", "例如 12000.00"),
      input("currency", "到账币种", "例如 CNY 或 USD"),
    ]))
  }
  return {
    schema: "2.0",
    header: { title: plain(`财务确认 · ${card.company}`), template: card.legalName && received ? "green" : "blue" },
    body: { elements },
  }
}

export async function dispatchFinanceCards() {
  const admin = createAdminSupabaseClient()
  const { data, error } = await admin.rpc("rpc_feishu_finance_claim")
  if (error) throw error

  let sent = 0
  let failed = 0
  for (const card of (data ?? []) as PendingFinanceCard[]) {
    let messageId: string | undefined
    let failure: string | undefined
    try {
      const result = await sendCardToUser(card.openId, buildFinanceCard(card), card.id)
      messageId = result.messageId
      if (!result.ok || !messageId) failure = `FEISHU_SEND_${result.code ?? "NO_MESSAGE_ID"}`
    } catch {
      failure = "FEISHU_REQUEST_FAILED"
    }
    const { data: saved, error: finishError } = await admin.rpc("rpc_feishu_finance_finish", {
      p_id: card.id,
      p_lease: card.lease,
      p_message_id: messageId ?? null,
      p_error: failure ?? null,
    })
    if (finishError || saved !== true || failure) failed += 1
    else sent += 1
  }
  return { sent, failed }
}

const toast = (type: "success" | "error", content: string) => ({ toast: { type, content } })

export async function confirmFinanceCard(
  messageId: string | undefined,
  openId: string | undefined,
  mode: unknown,
  rawForm: Record<string, unknown> | undefined,
) {
  if (!messageId || !openId || !rawForm || (mode !== "legalName" && mode !== "receipt")) {
    return toast("error", "无法识别这次提交，请重新打开财务卡片。")
  }
  const fields = mode === "legalName" ? ["legalName"] : ["receivedOn", "receivedAmount", "currency"]
  const values: Record<string, string> = {}
  for (const key of fields) {
    const input = rawForm[key]
    if (typeof input !== "string" || !input.trim()) return toast("error", "请填写完整的财务确认资料。")
    values[key] = input.trim()
  }
  if (values.legalName && values.legalName.length > 200) return toast("error", "签署主体全称过长。")
  if (mode === "receipt") values.currency = values.currency.toUpperCase()

  const { data, error } = await createAdminSupabaseClient().rpc("rpc_feishu_finance_confirm", {
    p_message_id: messageId,
    p_open_id: openId,
    p_values: values,
  })
  if (error || !data) {
    const message = error?.message ?? ""
    if (message.includes("ERR_NO_PERMISSION")) return toast("error", "此卡片已失效，或当前账号不是指定确认人。")
    if (message.includes("ERR_STATE")) return toast("error", "合同或财务资料已有变更，请到 CRM 查看。")
    if (message.includes("ERR_VALIDATION") || error?.code === "22008") {
      return toast("error", "请检查日期、金额和币种。到账日期应不晚于今天，金额须大于 0。")
    }
    return toast("error", "财务确认暂时失败，请稍后重试。")
  }
  return {
    ...toast("success", mode === "legalName" ? "已确认签署主体" : "已确认首笔到账"),
    card: { type: "raw", data: buildFinanceCard(data as FinanceCardData) },
  }
}
