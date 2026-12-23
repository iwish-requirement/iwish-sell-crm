import { NextResponse } from "next/server"
import { z } from "zod"
import { createAdminSupabaseClient } from "@/lib/supabase/admin"
import { authorizeOperations } from "@/lib/operations-handoffs/server"

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" } as const

const booleanParam = (fallback: "true" | "false") =>
  z.enum(["true", "false"]).default(fallback).transform(value => value === "true")

const querySchema = z.object({
  limit: z
    .string()
    .regex(/^\d+$/)
    .default("100")
    .transform(Number)
    .pipe(z.number().int().min(1).max(200)),
  offset: z
    .string()
    .regex(/^\d+$/)
    .default("0")
    .transform(Number)
    .pipe(z.number().int().min(0).max(100000)),
  includeHistory: booleanParam("true"),
  includeSem: booleanParam("false"),
  updatedSince: z.string().datetime({ offset: true }).optional(),
})

function singleParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name)
  if (value === null) return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

export async function GET(request: Request) {
  const expectedToken = process.env.CRM_ISEO_SYNC_TOKEN?.trim()
  if (!expectedToken) {
    return NextResponse.json({ error: "ISEO_SYNC_DISABLED" }, { status: 503, headers: NO_STORE_HEADERS })
  }
  if (!authorizeOperations(request, expectedToken)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401, headers: NO_STORE_HEADERS })
  }

  let searchParams: URLSearchParams
  try {
    searchParams = new URL(request.url).searchParams
  } catch {
    return NextResponse.json({ error: "INVALID_QUERY" }, { status: 400, headers: NO_STORE_HEADERS })
  }

  const parsed = querySchema.safeParse({
    limit: singleParam(searchParams, "limit"),
    offset: singleParam(searchParams, "offset"),
    includeHistory: singleParam(searchParams, "include_history"),
    includeSem: singleParam(searchParams, "include_sem"),
    updatedSince: singleParam(searchParams, "updated_since"),
  })
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_QUERY" }, { status: 400, headers: NO_STORE_HEADERS })
  }

  try {
    const { data, error } = await createAdminSupabaseClient().rpc("rpc_iseo_seo_contracts", {
      p_updated_since: parsed.data.updatedSince ?? null,
      p_include_history: parsed.data.includeHistory,
      p_include_sem: parsed.data.includeSem,
      p_limit: parsed.data.limit,
      p_offset: parsed.data.offset,
    })
    if (error || !data || typeof data !== "object") {
      return NextResponse.json(
        { error: "ISEO_SYNC_TEMPORARILY_UNAVAILABLE" },
        { status: 503, headers: NO_STORE_HEADERS },
      )
    }
    return NextResponse.json(data, { status: 200, headers: NO_STORE_HEADERS })
  } catch {
    return NextResponse.json(
      { error: "ISEO_SYNC_TEMPORARILY_UNAVAILABLE" },
      { status: 503, headers: NO_STORE_HEADERS },
    )
  }
}
