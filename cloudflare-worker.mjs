import nextWorker from "./.open-next/worker.js"

export { BucketCachePurge, DOQueueHandler, DOShardedTagCache } from "./.open-next/worker.js"

async function callScheduledJob(env, path, token) {
  const url = new URL(path, env.APP_PUBLIC_URL)
  const response = await env.WORKER_SELF_REFERENCE.fetch(url.toString(), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  })
  await response.body?.cancel()
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`)
}

export default {
  fetch: nextWorker.fetch,

  async scheduled(controller, env) {
    const jobs = []
    if (env.CRM_OPERATIONS_ENABLED === "true" && env.CRM_OPERATIONS_JOB_TOKEN) {
      jobs.push(callScheduledJob(env, "/api/jobs/operations-handoffs", env.CRM_OPERATIONS_JOB_TOKEN))
    }
    if (env.CRM_PROTECTION_JOB_TOKEN && new Date(controller.scheduledTime).getUTCMinutes() === 0) {
      jobs.push(callScheduledJob(env, "/api/jobs/crm-protection", env.CRM_PROTECTION_JOB_TOKEN))
    }
    if (env.CRM_FEISHU_FINANCE_JOB_TOKEN) {
      jobs.push(callScheduledJob(env, "/api/jobs/feishu-finance", env.CRM_FEISHU_FINANCE_JOB_TOKEN))
    }
    const scheduledAt = new Date(controller.scheduledTime)
    const utcHour = scheduledAt.getUTCHours()
    const utcMinute = scheduledAt.getUTCMinutes()
    // 每日北京时间 09:30（UTC 01:30）触发续费 45~1 天倒计时提醒；10:00（UTC 02:00）做一次幂等补发检查。
    if (
      env.CRM_RENEWAL_NOTIFY_JOB_TOKEN &&
      ((utcHour === 1 && utcMinute === 30) || (utcHour === 2 && utcMinute === 0))
    ) {
      jobs.push(callScheduledJob(env, "/api/jobs/renewal-notify", env.CRM_RENEWAL_NOTIFY_JOB_TOKEN))
    }
    const results = await Promise.allSettled(jobs)
    const failed = results.filter((result) => result.status === "rejected")
    if (failed.length) throw new AggregateError(failed.map((result) => result.reason), "CRM scheduled job failed")
  },
}
