"use client"

import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { getBrowserSupabaseClient } from "@/lib/supabase/client"

type CardState = "hidden" | "complete" | "unavailable" | "ready" | "resend" | "active" | "pending" | "enqueued"

export function DealFinanceCardAction({ leadId, submittedAt }: { leadId: string; submittedAt: string }) {
  const [state, setState] = useState<CardState>("hidden")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    async function refresh() {
      const { data, error } = await getBrowserSupabaseClient().rpc("rpc_deal_finance_card_action", {
        p_lead_id: leadId,
      })
      if (!active || error) return
      setState(data as CardState)
      if (data === "pending") timer = setTimeout(() => void refresh(), 10_000)
    }

    void refresh()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [leadId, submittedAt, saving])

  async function send() {
    setSaving(true)
    try {
      const { data, error } = await getBrowserSupabaseClient().rpc("rpc_deal_finance_card_action", {
        p_lead_id: leadId,
        p_enqueue: true,
      })
      if (error) throw error
      setState(data as CardState)
      if (data === "enqueued") toast.success("财务卡片已加入发送队列")
      if (data === "unavailable") toast.error("财务确认人暂不可用，请联系管理员")
    } catch {
      toast.error("财务卡片发送失败，请检查权限或稍后重试")
    } finally {
      setSaving(false)
    }
  }

  if (state === "hidden" || state === "complete") return null
  if (state === "active") return <p className="text-sm text-muted-foreground">财务卡片已发送，14 天内有效。</p>
  if (state === "pending" || state === "enqueued") return <p role="status" className="text-sm text-muted-foreground">财务卡片待发送</p>
  if (state === "unavailable") return <p className="text-sm text-muted-foreground">财务确认人暂不可用</p>

  return <Button type="button" variant="outline" disabled={saving} onClick={() => void send()}>
    {saving ? "正在提交…" : state === "resend" ? "补发财务卡片" : "发送财务卡片"}
  </Button>
}
