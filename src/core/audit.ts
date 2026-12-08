import { dbAdmin } from "@/db/client";
import type { AuditEventRow } from "@/db/types";

export interface AuditInput {
  clinicId: string;
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

/**
 * Write an audit event. Failures are logged but never block the primary operation
 * (audit durability improvements tracked in the security plan).
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  try {
    const { error } = await dbAdmin().from("audit_events").insert({
      clinic_id: input.clinicId,
      actor_user_id: input.actorUserId ?? null,
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      metadata: input.metadata ?? {},
      ip: input.ip ?? null,
    });
    if (error) console.error("[audit] write failed", { action: input.action, error: error.message });
  } catch (err) {
    console.error("[audit] write failed", err);
  }
}

export async function listAuditEvents(
  clinicId: string,
  limit = 100,
): Promise<AuditEventRow[]> {
  const { data, error } = await dbAdmin()
    .from("audit_events")
    .select("*")
    .eq("clinic_id", clinicId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []) as AuditEventRow[];
}
