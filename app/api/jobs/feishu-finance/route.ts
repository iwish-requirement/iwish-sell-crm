import { NextResponse } from "next/server"
import { isFeishuConfigured } from "@/lib/feishu/client"
import { dispatchFinanceCards } from "@/lib/feishu/finance"
import { authorizeOperations } from "@/lib/operations-handoffs/server"

export async function POST(request: Request) {
  if (!authorizeOperations(request, process.env.CRM_FEISHU_FINANCE_JOB_TOKEN)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 })
  }
  if (!isFeishuConfigured()) {
    return NextResponse.json({ error: "FEISHU_NOT_CONFIGURED" }, { status: 503 })
  }
  try {
    return NextResponse.json(await dispatchFinanceCards())
  } catch {
    return NextResponse.json({ error: "FINANCE_DISPATCH_UNAVAILABLE" }, { status: 503 })
  }
}
