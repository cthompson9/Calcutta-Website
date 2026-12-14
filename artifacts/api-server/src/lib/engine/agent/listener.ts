import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { z } from "zod/v4";
import { listenerResultSchema, resultFingerprint } from "../../listenerResult";
import { lockPool, previewAuthorized, executeAuthorized } from "./commands";
import { project } from "./projection";
import { requireThat, rows } from "../db";
import type { Receipt, Command } from "./contracts";

export async function submitPairedSale(
  poolId: number,
  auctionId: number,
  sessionId: string,
  input: z.infer<typeof listenerResultSchema>,
) {
  const principal = { id: "transport:commissioner" },
    fingerprint = resultFingerprint(input);
  return db.transaction(async (tx) => {
    await lockPool(tx, principal, poolId);
    const [active] = await rows(
      tx,
      sql`select s.id from listener_sessions s join auction_sessions a on a.id=s.auction_id where s.id=${sessionId} and a.id=${auctionId} and a.calcutta_id=${poolId} and s.revoked_at is null and s.expires_at>clock_timestamp() for update of s`,
    );
    requireThat(active, "FORBIDDEN", 403);
    const [bound] = await rows<{
      preview_id: string;
      fingerprint: string;
      approved_by: string | null;
      receipt: Receipt | null;
    }>(
      tx,
      sql`select l.preview_id,l.fingerprint,p.approved_by,r.response as receipt from agent_listener_requests l join agent_previews p on p.id=l.preview_id and p.pool_id=${poolId} left join agent_receipts r on r.preview_id=p.id where l.session_id=${sessionId} and l.request_key=${input.idempotencyKey}`,
    );
    if (bound) {
      requireThat(bound.fingerprint === fingerprint, "IDEMPOTENCY_CONFLICT");
      if (bound.receipt)
        return {
          saleId: bound.receipt.saleId!,
          idempotencyKey: input.idempotencyKey,
        };
      if (!bound.approved_by) return { previewId: bound.preview_id };
      const receipt = await executeAuthorized(
        principal,
        poolId,
        bound.preview_id,
        "listener:" + sessionId + ":" + input.idempotencyKey,
        tx,
      );
      return { saleId: receipt.saleId!, idempotencyKey: input.idempotencyKey };
    }
    const p = await project(tx, principal, poolId);
    const command: Command = {
      kind: "record_sale",
      lotId: String(input.lotId),
      nominationId: input.nominationId,
      totalCents: input.totalCents,
      allocations: input.allocations.map((a) => ({
        consortiumId: String(a.consortiumId),
        basisPoints: a.basisPoints,
      })),
    };
    const preview = await previewAuthorized(
      principal,
      p.snapshot.scope,
      command,
      tx,
    );
    await tx.execute(
      sql`insert into agent_listener_requests(session_id,request_key,fingerprint,preview_id) values(${sessionId},${input.idempotencyKey},${fingerprint},${preview.previewId})`,
    );
    return { previewId: preview.previewId };
  });
}
