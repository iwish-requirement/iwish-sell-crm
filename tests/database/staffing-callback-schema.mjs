// staffingCallback zod：systemClientId / systemProjectIds 可选且向后兼容。Run: node tests/database/staffing-callback-schema.mjs
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild")
const root = fileURLToPath(new URL("../../", import.meta.url))
const out = await build({
  absWorkingDir: root, entryPoints: ["lib/operations-handoffs/server.ts"], platform: "node", format: "cjs", bundle: true,
  write: false, outdir: "out", external: ["zod", "@supabase/supabase-js", "next/server"],
})
const module = { exports: {} }
new Function("require", "module", "exports", out.outputFiles[0].text)(require, module, module.exports)
const { staffingCallback } = module.exports
const id = "00000000-0000-4000-8000-000000000001"
const base = {
  handoffId: id, departmentId: id, workOrderId: "WO-1", scopeVersion: 1, version: 1, confirmedAt: "2026-12-09T10:00:00+08:00",
  projectLead: { id: "pm", name: "负责人" }, staffing: [{ serviceId: "performance/google", members: [{ id: "u", name: "甲" }] }],
}
const ok = extra => staffingCallback.safeParse({ ...base, ...extra })
assert.ok(ok({}).success, "legacy body without the new fields")
const parsed = ok({ systemClientId: "clt_188944c3e248", systemProjectIds: [33] })
assert.ok(parsed.success)
assert.equal(parsed.data.systemClientId, "clt_188944c3e248")
assert.deepEqual(parsed.data.systemProjectIds, [33])
assert.ok(!("systemClientId" in ok({}).data), "absent stays absent")
for (const bad of [
  { systemClientId: "" }, { systemClientId: 5 }, { systemClientId: null }, { systemProjectIds: [] }, { systemProjectIds: ["33"] },
  { systemProjectIds: [1.5] }, { systemProjectIds: [0] }, { systemProjectIds: [33, 33] }, { systemProjectIds: 33 },
]) assert.ok(!ok(bad).success, JSON.stringify(bad))
console.log("Passed staffingCallback system id schema.")
