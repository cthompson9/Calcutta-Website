import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { digest, rows, requireThat } from "../../engine/db";
import type { Principal } from "../../engine/agent/contracts";
import { CFP_2026, CFP_DEFAULT_RULES } from "./config";
import { espnSlots, espnTeams } from "./bindings";
import { installCfp2026 } from "./seed";
export async function manageInstallation(
  principal: Principal,
  action:
    "preview_installation" | "approve_installation" | "execute_installation",
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tenant = process.env.CALCUTTA_AGENT_TENANT?.trim();
  requireThat(principal.id === "transport:commissioner", "FORBIDDEN", 403);
  requireThat(tenant, "INSTALLATION_UNCONFIGURED");
  const fingerprint = digest({
    competition: CFP_2026,
    rules: CFP_DEFAULT_RULES,
    espnSlots,
    espnTeams,
    tenant,
    publicReads: process.env.CALCUTTA_AGENT_PUBLIC_RESULTS === "true",
  });
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(14812026,14)`);
    if (action === "preview_installation") {
      const id = randomUUID(),
        expiresAt = new Date(Date.now() + 600000).toISOString();
      await tx.execute(
        sql`insert into agent_installation_previews(id,principal_id,tenant_id,fingerprint,expires_at) values(${id},${principal.id},${tenant},${fingerprint},${expiresAt})`,
      );
      return {
        previewId: id,
        configuration: CFP_2026.id,
        expiresAt,
        changes: [
          "Install Calcutta XIV with 12 entries and auction lots, four rounds and 11 games.",
          "Apply the confirmed 90 advancement points, five champion bounties and five Elite D points.",
          process.env.CALCUTTA_AGENT_PUBLIC_RESULTS === "true"
            ? "Enable public read access to results."
            : "Restrict results to explicit pool grants.",
        ],
      };
    }
    const previewId = String(args.previewId);
    const [p] = await rows<{
      id: string;
      fingerprint: string;
      approved_at: string | null;
      retry_key: string | null;
      pool_id: number | null;
      receipt_id: string | null;
      alive: boolean;
    }>(
      tx,
      sql`select *,expires_at>clock_timestamp() as alive from agent_installation_previews where id=${previewId} and tenant_id=${tenant} and principal_id=${principal.id} for update`,
    );
    requireThat(p, "UNKNOWN_PREVIEW", 404);
    if (action === "execute_installation") {
      const [prior] = await rows<{
        id: string;
        receipt_id: string;
        pool_id: number;
      }>(
        tx,
        sql`select id,receipt_id,pool_id from agent_installation_previews where tenant_id=${tenant} and principal_id=${principal.id} and retry_key=${String(args.idempotencyKey)}`,
      );
      if (prior) {
        requireThat(prior.id === previewId, "IDEMPOTENCY_CONFLICT");
        return { commandId: prior.receipt_id, poolId: prior.pool_id };
      }
    }
    if (action === "approve_installation" && p.approved_at) return {previewId, approved:true};
    requireThat(!p.receipt_id, "PREVIEW_CONSUMED");
    requireThat(p.alive, "PREVIEW_EXPIRED");
    requireThat(p.fingerprint === fingerprint, "STALE_CONTEXT");
    if (action === "approve_installation") {
      await tx.execute(
        sql`update agent_installation_previews set approved_at=coalesce(approved_at,now()) where id=${previewId}`,
      );
      return { previewId, approved: true };
    }
    requireThat(p.approved_at, "APPROVAL_REQUIRED", 403);
    const poolId = await installCfp2026(tenant, principal.id, tx),
      commandId = randomUUID();
    await tx.execute(
      sql`update agent_installation_previews set retry_key=${String(args.idempotencyKey)},pool_id=${poolId},receipt_id=${commandId} where id=${previewId}`,
    );
    return { poolId, commandId };
  });
}
