import { getBrowserSupabaseClient } from "@/lib/supabase/client"

export type CrmNotificationItem = {
  id: string
  category: string
  title: string
  body: string
  linkPath: string | null
  entityType: string | null
  entityId: string | null
  metadata: Record<string, unknown>
  readAt: string | null
  createdAt: string
}

export type CrmNotificationListResponse = {
  unreadCount: number
  items: CrmNotificationItem[]
}

export async function loadCrmNotifications(limit = 30): Promise<CrmNotificationListResponse> {
  const { data, error } = await getBrowserSupabaseClient().rpc("rpc_crm_notifications_list", { p_limit: limit })
  if (error) {
    if (error.code === "PGRST202") return { unreadCount: 0, items: [] }
    throw error
  }
  const value = data as Partial<CrmNotificationListResponse> | null
  return {
    unreadCount: Number(value?.unreadCount ?? 0),
    items: Array.isArray(value?.items) ? value.items : [],
  }
}

export async function markCrmNotificationsRead(ids?: string[]): Promise<number> {
  const { data, error } = await getBrowserSupabaseClient().rpc("rpc_crm_notifications_mark_read", {
    p_ids: ids && ids.length > 0 ? ids : null,
  })
  if (error) {
    if (error.code === "PGRST202") return 0
    throw error
  }
  return Number(data ?? 0)
}
