import { NextRequest, NextResponse } from "next/server"
import { createAdminSupabaseClient } from "@/lib/supabase/admin"
import { isFeishuConfigured, sendCardToUser } from "@/lib/feishu/client"
import {
  buildFeishuDedupeUuid,
  buildRenewalDedupeKey,
  buildRenewalReminderCard,
  formatInAppRenewalNotification,
  type RenewalReminderTarget,
} from "@/lib/feishu/renewal-reminder"

function getExpectedToken(): string {
  return (
    process.env.CRM_RENEWAL_NOTIFY_JOB_TOKEN ??
    process.env.RENEWAL_WECHAT_JOB_TOKEN ??
    ""
  ).trim()
}

function getRequestToken(req: NextRequest): string {
  const auth = (req.headers.get("authorization") ?? "").trim()
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim()
  return (req.headers.get("x-job-token") ?? "").trim()
}

function getAppPublicUrl(): string {
  return (process.env.APP_PUBLIC_URL ?? "https://sell.iwishweb.com").trim()
}

export async function POST(req: NextRequest) {
  const expected = getExpectedToken()
  if (!expected) {
    return NextResponse.json({ ok: false, error: "server_misconfigured" }, { status: 500 })
  }
  const provided = getRequestToken(req)
  if (!provided || provided !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }

  const dateParam = req.nextUrl.searchParams.get("date")?.trim() || null
  if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    return NextResponse.json({ ok: false, error: "invalid_date" }, { status: 400 })
  }

  const admin = createAdminSupabaseClient()
  const { data, error } = await admin.rpc("rpc_renewal_reminder_due_targets", {
    p_today: dateParam,
  })
  if (error) {
    console.error("rpc_renewal_reminder_due_targets failed", error)
    return NextResponse.json({ ok: false, error: error.message || "load_targets_failed" }, { status: 500 })
  }

  const payload = (data ?? {}) as { today?: string; targets?: RenewalReminderTarget[] }
  const targets = Array.isArray(payload.targets) ? payload.targets : []
  const appUrl = getAppPublicUrl()
  const feishuReady = isFeishuConfigured()

  let inAppCreated = 0
  let feishuSent = 0
  let feishuMissingOpenId = 0
  let feishuNotConfigured = 0
  let feishuFailed = 0

  for (const target of targets) {
    const dedupeKey = buildRenewalDedupeKey(target.leadId, target.targetEndDate, target.milestoneDays)

    // 1) 系统内通知（幂等写入）
    let inAppId = target.inAppNotificationId
    if (!inAppId) {
      const formatted = formatInAppRenewalNotification(target)
      const { data: notifRow, error: notifErr } = await admin
        .from("crm_notifications")
        .upsert(
          {
            recipient_id: target.recipientId,
            category: "renewal_reminder",
            title: formatted.title,
            body: formatted.body,
            link_path: formatted.linkPath,
            entity_type: "renewal",
            entity_id: target.leadId,
            dedupe_key: dedupeKey,
            metadata: {
              milestoneDays: target.milestoneDays,
              targetEndDate: target.targetEndDate,
              companyName: target.companyName,
              contractNumber: target.contractNumber,
              opsDepartmentNames: target.opsDepartmentNames,
            },
          },
          { onConflict: "dedupe_key" },
        )
        .select("id")
        .single()

      if (notifErr) {
        console.error("Insert crm_notifications failed", { leadId: target.leadId, notifErr })
      } else if (notifRow?.id) {
        inAppId = String(notifRow.id)
        inAppCreated += 1
      }
    }

    // 2) 飞书通知（仅发负责销售本人，按 dedupe uuid 防重）
    let feishuStatus = target.existingFeishuStatus ?? "pending"
    let feishuMessageId: string | null = null
    let feishuError: string | null = null

    if (feishuStatus !== "sent") {
      if (!feishuReady) {
        feishuStatus = "not_configured"
        feishuNotConfigured += 1
      } else if (!target.feishuOpenId) {
        feishuStatus = "missing_open_id"
        feishuMissingOpenId += 1
      } else {
        try {
          const card = buildRenewalReminderCard(target, appUrl)
          const sendRes = await sendCardToUser(
            target.feishuOpenId,
            card,
            buildFeishuDedupeUuid(dedupeKey),
          )
          if (sendRes.ok) {
            feishuStatus = "sent"
            feishuMessageId = sendRes.messageId ?? null
            feishuSent += 1
          } else {
            feishuStatus = "failed"
            feishuError = `code=${sendRes.code ?? -1}:${sendRes.msg ?? "unknown"}`
            feishuFailed += 1
          }
        } catch (err) {
          feishuStatus = "failed"
          feishuError = err instanceof Error ? err.message : String(err)
          feishuFailed += 1
        }
      }
    }

    // 3) 写入/更新发送防重日志
    const { error: logErr } = await admin.from("crm_renewal_reminder_logs").upsert(
      {
        lead_id: target.leadId,
        recipient_id: target.recipientId,
        target_end_date: target.targetEndDate,
        milestone_days: target.milestoneDays,
        in_app_notification_id: inAppId,
        feishu_status: feishuStatus,
        feishu_message_id: feishuMessageId,
        feishu_error: feishuError,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "lead_id,target_end_date,milestone_days" },
    )

    if (logErr) {
      console.error("Upsert crm_renewal_reminder_logs failed", { leadId: target.leadId, logErr })
    }
  }

  return NextResponse.json({
    ok: true,
    today: payload.today ?? dateParam,
    dueTargets: targets.length,
    inAppCreated,
    feishuSent,
    feishuMissingOpenId,
    feishuNotConfigured,
    feishuFailed,
  })
}
