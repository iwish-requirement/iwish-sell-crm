"use client"

import { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Bell, CheckCheck, RefreshCw } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import {
  loadCrmNotifications,
  markCrmNotificationsRead,
  type CrmNotificationItem,
} from "@/lib/services/notifications"

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ""
  const diffMin = Math.floor((Date.now() - ts) / 60_000)
  if (diffMin < 1) return "刚刚"
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  return new Date(ts).toLocaleDateString("zh-CN")
}

export function NotificationBell() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  const [items, setItems] = useState<CrmNotificationItem[]>([])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const res = await loadCrmNotifications(40)
      setUnreadCount(res.unreadCount)
      setItems(res.items)
    } catch (error) {
      console.error("Failed to load CRM notifications", error)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  async function handleMarkAllRead() {
    try {
      await markCrmNotificationsRead()
      setUnreadCount(0)
      const nowIso = new Date().toISOString()
      setItems(prev => prev.map(item => (item.readAt ? item : { ...item, readAt: nowIso })))
    } catch (error) {
      console.error("Failed to mark all notifications read", error)
    }
  }

  async function handleItemClick(item: CrmNotificationItem) {
    if (!item.readAt) {
      try {
        await markCrmNotificationsRead([item.id])
        setUnreadCount(prev => Math.max(0, prev - 1))
        setItems(prev => prev.map(x => (x.id === item.id ? { ...x, readAt: new Date().toISOString() } : x)))
      } catch (error) {
        console.error("Failed to mark notification read", error)
      }
    }
    setOpen(false)
    if (item.linkPath) {
      router.push(item.linkPath)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="relative"
        aria-label={unreadCount > 0 ? `系统通知（${unreadCount} 条未读）` : "系统通知"}
        onClick={() => setOpen(true)}
      >
        <Bell className="h-5 w-5" />
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-destructive-foreground">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b pb-3">
            <div className="flex items-center justify-between gap-2 pr-6">
              <div>
                <SheetTitle className="flex items-center gap-2">
                  系统通知
                  {unreadCount > 0 && <Badge variant="destructive" className="text-xs">{unreadCount} 未读</Badge>}
                </SheetTitle>
                <SheetDescription>含客户续费倒计时（45~1 天）个人提醒</SheetDescription>
              </div>
              <div className="flex items-center gap-1">
                <Button type="button" variant="ghost" size="icon" onClick={() => void refresh()} disabled={loading}>
                  <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                  <span className="sr-only">刷新通知</span>
                </Button>
                {unreadCount > 0 && (
                  <Button type="button" variant="outline" size="sm" onClick={() => void handleMarkAllRead()}>
                    <CheckCheck className="mr-1 h-3.5 w-3.5" />
                    全部已读
                  </Button>
                )}
              </div>
            </div>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto py-3">
            {items.length === 0 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">暂无系统通知</p>
            ) : (
              items.map(item => {
                const unread = !item.readAt
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleItemClick(item)}
                    className={`w-full rounded-lg border p-3 text-left transition-colors hover:bg-accent/50 ${
                      unread ? "border-primary/40 bg-primary/5" : "border-border bg-card"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className={`text-sm ${unread ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                        {item.title}
                      </p>
                      {unread && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-destructive" />}
                    </div>
                    <p className="mt-1 whitespace-pre-line text-xs text-muted-foreground">{item.body}</p>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>{formatRelativeTime(item.createdAt)}</span>
                      {item.linkPath && <span className="text-primary">点击前往跟进 →</span>}
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
