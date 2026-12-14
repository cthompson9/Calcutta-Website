import type { Competition, Distribution } from '../contracts';
import type { OutcomePredicate } from '../predicates';

/** Transport-neutral contracts. The authenticated principal is injected by the
 * transport; it is never accepted from an agent's tool arguments. */
export type Principal = { id: string };
export type Scope = { poolId: number; revision: string; snapshotId: string | null };
export type Capability = 'read' | 'export' | 'propose_trade' | 'approve_trade' |
  'record_bid' | 'nominate_lot' | 'record_sale' | 'correct_sale' | 'refresh_actuals' | 'recalculate_mtm' |
  'finalize_settlement' | 'configure_pool' | 'add_consortium' | 'complete_auction';
export type Portfolio = { id: string; positions: Readonly<Record<string, number>>; cost: number };
export type Snapshot = {
  scope: Scope; competition: Competition; name: string; asOf: string;
  actualsRevision: string; valuationActualsRevision: string | null;
  valuationStatus: 'current' | 'stale' | 'unavailable'; warnings: readonly string[];
  /** All monetary values in this interface are USD; ledger adapter owns cents. */
  pot: number; portfolios: readonly Portfolio[];
  distribution: Distribution | null; capabilities: readonly Capability[];
};
export type ScenarioQuery = {
  poolId: number; revision: string; snapshotId: string; portfolioId: string;
  condition?: OutcomePredicate;
};
export type Command =
  | { kind: 'propose_trade'; entryId: string; sellerId: string; buyerId: string; basisPoints: number; totalCents: number }
  | { kind: 'approve_trade'; tradeId: string }
  | { kind: 'add_consortium'; name:string; enrollOwners?:boolean | undefined; owners:readonly {bidderId:string;basisPoints:number}[] }
  | { kind: 'complete_auction' }
  | { kind: 'record_bid'; lotId:string; nominationId:string; totalCents:number }
  | { kind: 'nominate_lot'; lotId: string }
  | { kind: 'record_sale'; lotId: string; nominationId: string; totalCents: number; allocations: readonly { consortiumId: string; basisPoints: number }[] }
  | { kind: 'correct_sale'; saleId: string; totalCents: number; reason: string }
  | { kind: 'refresh_actuals' }
  | { kind: 'recalculate_mtm' }
  | { kind: 'finalize_settlement' }
  | { kind: 'configure_pool'; configurationId: string };
export type CommandPreview = {
  previewId: string; scope: Scope; command: Command; expiresAt: string;
  changes: readonly string[]; requiresApproval: boolean;
};
export type Receipt = { commandId: string; poolId: number; revision: string; status: 'applied' | 'queued'; jobId?: string; saleId?: number };
/** Implement against the existing ledger and authorization system. Never trust
 * a client-supplied approval boolean. The execute transaction must check stored
 * preview, principal, scope, role/delegation, expiry, approval and revision;
 * retry keys are scoped to principal+pool and request fingerprint. */
export interface AgentStore {
  readAuthorized(principal: Principal, poolId: number): Promise<Snapshot>;
  previewAuthorized(principal: Principal, scope: Scope, command: Command): Promise<CommandPreview>;
  executeAuthorized(principal: Principal, poolId: number, previewId: string, idempotencyKey: string): Promise<Receipt>;
}
