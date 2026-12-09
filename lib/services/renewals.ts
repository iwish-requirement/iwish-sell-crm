import { getBrowserSupabaseClient } from "@/lib/supabase/client"
import type { RenewalCenterWorkspace, RenewalRecordUpdatePayload } from "./renewal-logic"

export * from "./renewal-logic"

export async function loadRenewalCenterWorkspace(): Promise<RenewalCenterWorkspace> {
  const { data, error } = await getBrowserSupabaseClient().rpc("rpc_renewal_center_list")
  if (error) throw error
  return data as RenewalCenterWorkspace
}

export async function saveRenewalRecord(leadId: string, payload: RenewalRecordUpdatePayload) {
  const { data, error } = await getBrowserSupabaseClient().rpc("rpc_renewal_record_upsert", {
    p_lead_id: leadId,
    p_payload: payload,
  })
  if (error) throw error
  return data
}
