import { invariant, type WeightedPayout } from '../contracts';
import { matches, type OutcomePredicate } from '../predicates';
import { portfolio } from '../valuation';
import type { AgentStore, Command, Principal, ScenarioQuery, Scope, Snapshot } from './contracts';

function id(v: unknown): asserts v is string { invariant(typeof v === 'string' && v.trim().length > 0 && v.length <= 128, 'INVALID_ID'); }
function poolId(v: number) { invariant(Number.isSafeInteger(v) && v > 0, 'INVALID_POOL'); }
function integer(v: number, min: number, max = Number.MAX_SAFE_INTEGER) { invariant(Number.isSafeInteger(v) && v >= min && v <= max, 'INVALID_INTEGER'); }
function checkScope(snapshot: Snapshot, scope: Scope) {
  invariant(snapshot.scope.poolId === scope.poolId && snapshot.scope.revision === scope.revision && snapshot.scope.snapshotId === scope.snapshotId, 'STALE_CONTEXT');
}
/** Runtime input validation. Unknown predicate kinds and unrecognized identities
 * are invalid requests, not legitimate zero-probability scenarios. */
export function validatePredicate(value: unknown, snapshot: Snapshot): asserts value is OutcomePredicate {
  const teams = new Set(snapshot.competition.teams.map(t => t.id));
  const slots = new Map(snapshot.competition.slots.map(s => [s.id,s]));
  const stages = new Set([...snapshot.competition.slots.map(s=>s.stage), ...snapshot.competition.byes.map(b=>b.stage)]);
  let nodes = 0;
  const team = (v: unknown) => { id(v); invariant(teams.has(v), 'UNKNOWN_TEAM'); };
  const stage = (v: unknown) => { id(v); invariant(stages.has(v), 'UNKNOWN_STAGE'); };
  function slot(v: unknown) { id(v); const s = slots.get(v); invariant(s, 'UNKNOWN_SLOT'); return s; }
  function visit(v: unknown, depth: number): void {
    invariant(++nodes <= 64 && depth <= 8 && typeof v === 'object' && v !== null && !Array.isArray(v), 'INVALID_PREDICATE');
    const p = v as Record<string, unknown>;
    const fields = (...allowed: string[]) => invariant(Object.keys(p).every(k=>allowed.includes(k)), 'UNKNOWN_PREDICATE_FIELD');
    switch(p.kind) {
      case 'champion': fields('kind','team'); team(p.team); break;
      case 'stage_participant': fields('kind','team','stage'); team(p.team); stage(p.stage); break;
      case 'game_loser': case 'game_winner': { fields('kind','team','slotId','number','opponent'); team(p.team); const s=slot(p.slotId); integer(p.number as number,1,s.bestOf); if(p.opponent!==undefined){team(p.opponent); invariant(p.team!==p.opponent,'INVALID_MATCHUP');} break; }
      case 'game_matchup': { fields('kind','teams','slotId','number'); const s=slot(p.slotId); integer(p.number as number,1,s.bestOf); invariant(Array.isArray(p.teams)&&p.teams.length===2&&p.teams[0]!==p.teams[1],'INVALID_MATCHUP'); p.teams.forEach(team); break; }
      case 'win_count': fields('kind','team','stage','atLeast'); team(p.team); if(p.stage!==undefined) stage(p.stage); integer(p.atLeast as number,0); break;
      case 'series_length': { fields('kind','slotId','atLeast'); const s=slot(p.slotId); integer(p.atLeast as number,1,s.bestOf); break; }
      case 'and': case 'or': fields('kind','clauses'); invariant(Array.isArray(p.clauses)&&p.clauses.length>0&&p.clauses.length<=16,'INVALID_CLAUSES'); p.clauses.forEach(c=>visit(c,depth+1)); break;
      case 'not': fields('kind','clause'); visit(p.clause,depth+1); break;
      default: throw new Error('UNKNOWN_PREDICATE');
    }
  }
  visit(value,0);
}
function validateCommand(c: Command) {
  // Strict transport schemas must also reject extraneous fields before dispatch.
  switch(c.kind) {
    case 'propose_trade': id(c.entryId); id(c.sellerId); id(c.buyerId); invariant(c.sellerId!==c.buyerId,'INVALID_COUNTERPARTY'); integer(c.basisPoints,1,10000); integer(c.totalCents,0); break;
    case 'complete_auction': break;
    case 'add_consortium': {
      id(c.name); invariant(c.owners.length>0 && c.owners.length<=25,'INVALID_OWNERS');
      const ids=new Set<string>();let total=0;
      for(const row of c.owners){id(row.bidderId);invariant(!ids.has(row.bidderId),'DUPLICATE_OWNER');ids.add(row.bidderId);integer(row.basisPoints,1,10000);total+=row.basisPoints;}
      invariant(total===10000,'INVALID_SPLIT');break;
    }
    case 'approve_trade': id(c.tradeId); break;
    case 'record_bid': id(c.lotId); id(c.nominationId); integer(c.totalCents,1,100000000); break;
    case 'nominate_lot': id(c.lotId); break;
    case 'record_sale': { id(c.lotId); id(c.nominationId); integer(c.totalCents,1); invariant(Array.isArray(c.allocations)&&c.allocations.length>0&&c.allocations.length<=100,'INVALID_ALLOCATIONS'); const seen=new Set<string>(); let total=0; for(const a of c.allocations){id(a.consortiumId); invariant(!seen.has(a.consortiumId),'DUPLICATE_CONSORTIUM'); seen.add(a.consortiumId); integer(a.basisPoints,1,10000); total+=a.basisPoints;} invariant(total===10000,'INVALID_SPLIT'); break; }
    case 'correct_sale': id(c.saleId); integer(c.totalCents,1); invariant(typeof c.reason==='string'&&c.reason.trim().length>0&&c.reason.length<=1000,'INVALID_REASON'); break;
    case 'configure_pool': id(c.configurationId); break;
    case 'refresh_actuals': case 'recalculate_mtm': case 'finalize_settlement': break;
    default: throw new Error('UNKNOWN_COMMAND');
  }
}
/** UI, CLI and MCP call these same services. No provider request or refresh in
 * a read path. Store adapter must return a consistent, authorized projection. */
export function createAgentService(store: AgentStore) {
  async function read(principal: Principal, pool: number) { id(principal.id); poolId(pool); const s=await store.readAuthorized(principal,pool); invariant(s.scope.poolId===pool&&s.capabilities.includes('read'),'FORBIDDEN'); return s; }
  return {
    async getContext(principal: Principal, pool: number) {
      const s=await read(principal,pool);
      return { scope:s.scope, name:s.name, competitionId:s.competition.id, asOf:s.asOf, actualsRevision:s.actualsRevision, valuationActualsRevision:s.valuationActualsRevision, valuationStatus:s.valuationStatus, warnings:s.warnings, pot:s.pot, currency:'USD' as const, capabilities:s.capabilities, teamIds:s.competition.teams.map(t=>t.id), portfolios:s.portfolios.map(p=>({id:p.id})), resources:['competition','positions','valuation-status'] };
    },
    async readResource(principal: Principal, scope: Scope, resource: 'competition' | 'positions' | 'valuation-status') {
      const s=await read(principal,scope.poolId); checkScope(s,scope);
      switch(resource) {
        case 'competition': return { scope:s.scope, resource, data:s.competition };
        case 'positions': return { scope:s.scope, resource, data:s.portfolios };
        case 'valuation-status': return { scope:s.scope, resource, data:{ status:s.valuationStatus, actualsRevision:s.actualsRevision, valuationActualsRevision:s.valuationActualsRevision, asOf:s.asOf, warnings:s.warnings } };
        default: throw new Error('UNKNOWN_RESOURCE');
      }
    },
    async analyze(principal: Principal, q: ScenarioQuery) {
      id(q.revision); id(q.snapshotId); id(q.portfolioId);
      const s=await read(principal,q.poolId); checkScope(s,q);
      invariant(s.valuationStatus==='current'&&s.distribution&&s.actualsRevision===s.valuationActualsRevision,'VALUATION_NOT_CURRENT');
      const p=s.portfolios.find(p=>p.id===q.portfolioId); invariant(p,'UNKNOWN_OR_UNAUTHORIZED_PORTFOLIO');
      if(q.condition!==undefined) validatePredicate(q.condition,s);
      const filter=q.condition ? (row: WeightedPayout)=>matches(s.competition,row.outcome,q.condition!) : undefined;
      const result=portfolio(s.distribution,s.competition.teams.map(t=>t.id),p.positions,s.pot,p.cost,filter);
      return { scope:s.scope, asOf:s.asOf, basis:'net_mtm' as const, currency:'USD' as const, distributionKind:s.distribution.kind, fullPayoutDistribution:s.distribution.fullPayoutDistribution, status:result.probability===0?(s.distribution.kind==='exact'?'impossible':'no_sample_support'):'available', riskStatus:result.risk===null?'unavailable':s.distribution.kind==='exact'?'exact_under_model':'estimated', ...result };
    },
    async preview(principal: Principal, scope: Scope, command: Command) {
      const s=await read(principal,scope.poolId); checkScope(s,scope); validateCommand(command); invariant(s.capabilities.includes(command.kind),'FORBIDDEN');
      const p=await store.previewAuthorized(principal,scope,command); invariant(p.scope.poolId===scope.poolId&&p.scope.revision===scope.revision&&p.scope.snapshotId===scope.snapshotId,'INVALID_PREVIEW_SCOPE'); return p;
    },
    async execute(principal: Principal, pool: number, previewId: string, idempotencyKey: string) {
      // Do not re-read current revision before retry: the original command may
      // have advanced it. Adapter must check receipt/idempotency before CAS.
      id(principal.id); poolId(pool); id(previewId); id(idempotencyKey);
      const r=await store.executeAuthorized(principal,pool,previewId,idempotencyKey); invariant(r.poolId===pool,'INVALID_RECEIPT_SCOPE'); return r;
    },
  };
}
