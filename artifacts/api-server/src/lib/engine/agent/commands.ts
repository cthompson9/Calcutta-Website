import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { expandSaleAllocations } from "../../auctionAllocations";
import { finalizeAuctionSale } from "../../finalizeAuctionSale";
import { event } from "../../auctionState";
import { createPendingTrade, validateTradeOwnership } from "../../tradeService";
import { OWNERSHIP_SEASON_LOCK_NAMESPACE } from "../../ownershipShares";
import { digest, rows, requireThat, type Tx } from "../db";
import { settlementView } from "../settlement";
import type { Command, CommandPreview, Principal, Receipt, Scope } from "./contracts";
import { grantFor, project, type Projection } from "./projection";
export const stableId=(s:string)=>{requireThat(/^[1-9]\d{0,9}$/.test(s)&&Number(s)<=2147483647,"INVALID_ID",400); return Number(s);};
type PreviewRow={id:string; principal_id:string; revision:string; snapshot_id:string|null; command:Command; fingerprint:string;
  approved_by:string|null; expires_at:Date; changes:string[]};
async function lockPool(tx:Tx,principal:Principal,id:number){
  await grantFor(tx,principal,id,true);
  const [p]=await rows<{season_id:number}>(tx,sql`select c.season_id from calcuttas c join agent_competitions a on a.pool_id=c.id
    where a.pool_id=${id} for update of a`);
  requireThat(p,"FORBIDDEN",403);
  await tx.execute(sql`select pg_advisory_xact_lock(${OWNERSHIP_SEASON_LOCK_NAMESPACE},${p.season_id})`);
  await tx.execute(sql`select id from auction_sessions where calcutta_id=${id} for update`);
}
function sameScope(s:Scope,p:Projection){
  requireThat(s.revision===p.snapshot.scope.revision && s.snapshotId===p.snapshot.scope.snapshotId,"STALE_CONTEXT");
}
function needsApproval(c:Command){return c.kind!=="propose_trade";}
async function run(tx:Tx,p:Projection,principal:Principal,c:Command,apply=false,previewId?:string) {
  requireThat(p.snapshot.capabilities.includes(c.kind),"FORBIDDEN",403);
  const auction=p.auction,poolId=p.pool.id;
  const changes:string[]=[];let jobId:string|undefined;
  switch(c.kind){
    case "record_sale":
    case "nominate_lot": {
      const [lot]=await rows<{id:number;display_name:string;status:string;nomination_id:string|null;entry_id:number}>(tx,sql`select * from auction_lots where auction_id=${auction.id} and id=${stableId(c.lotId)} for update`);
      requireThat(lot && auction.status!=="complete","LOT_UNAVAILABLE");
      if(c.kind==="nominate_lot"){
        requireThat(lot.status==="available" && auction.current_lot_id===null,"LOT_UNAVAILABLE");
        changes.push("Nominate "+lot.display_name);
        if(apply){const nomination=randomUUID();
          await tx.execute(sql`update auction_lots set status='bidding',nomination_id=${nomination},nomination_sequence=(select coalesce(max(nomination_sequence),0)+1 from auction_lots where auction_id=${auction.id}),nominated_at=now(),current_bid_cents=null where id=${lot.id}`);
          await tx.execute(sql`update auction_sessions set status='live',current_lot_id=${lot.id},revision=revision+1,started_at=coalesce(started_at,now()) where id=${auction.id}`);
          await event(tx,auction.id,"lot_nominated",{lotId:lot.id},previewId,nomination);
        }
      }else{
        requireThat(auction.status==="live" && auction.current_lot_id===lot.id && lot.status==="bidding" && lot.nomination_id===c.nominationId,"NOMINATION_CHANGED");
        requireThat(c.totalCents<=100000000 && c.allocations.length<=8,"INVALID_SALE",400);
        const allocations=c.allocations.map(a=>({consortiumId:stableId(a.consortiumId),share:a.basisPoints/10000}));
        const expanded=await expandSaleAllocations(tx,auction.id,allocations,c.totalCents,false);
        requireThat(expanded.every(a=>a.cents>0),"INVALID_SPLIT");
        changes.push("Sell "+lot.display_name+" for "+c.totalCents+" USD cents",...expanded.map(a=>"Bidder "+a.bidderId+": "+a.cents+" cents"));
        if(apply)await finalizeAuctionSale(poolId,auction.id,lot.id,{totalCents:c.totalCents,allocations,expectedRevision:auction.revision},undefined,tx);
      }break;
    }
    case "propose_trade":{
      const entry=p.entries.find(e=>e.id===stableId(c.entryId));
      requireThat(entry && p.grant.bidder_id===stableId(c.sellerId),"FORBIDDEN",403);
      const buyer=stableId(c.buyerId);
      const [party]=await rows(tx,sql`select 1 from agent_pool_grants where pool_id=${poolId} and bidder_id=${buyer} and revoked_at is null
        union select 1 from auction_consortium_owners where auction_id=${auction.id} and bidder_id=${buyer}`);
      requireThat(party,"UNKNOWN_COUNTERPARTY",400);
      const args={seasonId:p.pool.season_id,teamId:entry.team_id,entryId:entry.id,fromBidderId:p.grant.bidder_id,toBidderId:buyer,percentage:c.basisPoints/100};
      requireThat(!await validateTradeOwnership(args,tx),"INVALID_TRADE");
      changes.push("Propose "+c.basisPoints+" basis points of "+entry.name+" to bidder "+buyer+" for "+c.totalCents+" USD cents");
      if(apply){const created=await createPendingTrade(tx,{...args,sport:"CFB",calcuttaId:poolId,price:c.totalCents/100,tradeDate:new Date().toISOString().slice(0,10)});
        requireThat(created.ok,"INVALID_TRADE");}
      break;
    }
    case "approve_trade":{
      const [t]=await rows<{id:number;entry_id:number;team_id:number;from_bidder_id:number;to_bidder_id:number;percentage:string;price:string}>(tx,sql`
        select t.* from trades t join calcutta_entries e on e.id=t.entry_id where e.calcutta_id=${poolId} and t.id=${stableId(c.tradeId)} and t.status='pending' for update of t`);
      requireThat(t,"TRADE_UNAVAILABLE");
      requireThat(!await validateTradeOwnership({entryId:t.entry_id,fromBidderId:t.from_bidder_id,toBidderId:t.to_bidder_id,percentage:Number(t.percentage)},tx,true),"INVALID_TRADE");
      changes.push("Approve trade "+t.id+" for "+t.percentage+"% at USD "+t.price);
      if(apply){
        await tx.execute(sql`update trades set status='approved',decision_at=now(),decision_source='commissioner_api' where id=${t.id}`);
        await tx.execute(sql`insert into positions(entry_id,bidder_id,ownership_share,source,cost_basis,trade_id)
          values(${t.entry_id},${t.from_bidder_id},-${t.percentage}::numeric/100,'trade',-${t.price}::numeric,${t.id}),
                (${t.entry_id},${t.to_bidder_id},${t.percentage}::numeric/100,'trade',${t.price}::numeric,${t.id})`);
      }
      break;
    }
    case "refresh_actuals":case "recalculate_mtm":{
      changes.push(c.kind==="refresh_actuals"?"Queue a verified ESPN refresh":"Queue an official market valuation");
      if(apply){const [job]=await rows<{id:string}>(tx,sql`insert into agent_jobs(id,pool_id,kind,status,requested_by)
        values(${randomUUID()},${poolId},${c.kind},'queued',${principal.id}) on conflict(pool_id,kind) where status in ('queued','running')
        do update set kind=excluded.kind returning id`);jobId=job!.id;}
      break;
    }
    case "finalize_settlement":{
      const s=settlementView(p);requireThat(s.blockers.length===0,"SETTLEMENT_BLOCKED");
      changes.push(...s.balances.map(b=>"Bidder "+b.bidderId+" balance "+b.netCents+" USD cents"));
      if(apply)await tx.execute(sql`insert into agent_settlements(pool_id,balances,preview_id) values(${poolId},${JSON.stringify(s)}::jsonb,${previewId!})`);
      break;
    }
    default: requireThat(false,"UNSUPPORTED_COMMAND",400);
  }
  return {changes,jobId};
}
export async function previewAuthorized(principal:Principal,scope:Scope,command:Command):Promise<CommandPreview>{
  return db.transaction(async tx=>{
    await lockPool(tx,principal,scope.poolId);
    const p=await project(tx,principal,scope.poolId);sameScope(scope,p);
    const {changes}=await run(tx,p,principal,command);
    const id=randomUUID(), fingerprint=digest({principal:principal.id,scope,command});
    const [saved]=await rows<{expires_at:Date}>(tx,sql`insert into agent_previews(id,pool_id,principal_id,revision,snapshot_id,command,fingerprint,changes,expires_at)
      values(${id},${scope.poolId},${principal.id},${scope.revision},${scope.snapshotId},${JSON.stringify(command)}::jsonb,${fingerprint},${JSON.stringify(changes)}::jsonb,clock_timestamp()+interval '10 minutes') returning expires_at`);
    return {previewId:id,scope,command,changes,requiresApproval:needsApproval(command),expiresAt:saved!.expires_at.toISOString()};
  });
}
async function stored(tx:Tx,poolId:number,id:string){
  const [prev]=await rows<PreviewRow>(tx,sql`select * from agent_previews where pool_id=${poolId} and id=${id} for update`);
  requireThat(prev,"UNKNOWN_PREVIEW",404);return prev;
}
function verifyPreview(prev:PreviewRow,scope:Scope){
  requireThat(prev.expires_at.getTime()>Date.now(),"PREVIEW_EXPIRED");
  requireThat(prev.revision===scope.revision&&prev.snapshot_id===scope.snapshotId,"STALE_CONTEXT");
  requireThat(prev.fingerprint===digest({principal:prev.principal_id,scope,command:prev.command}),"INVALID_PREVIEW");
}
export async function approvePreview(principal:Principal,poolId:number,id:string){
  return db.transaction(async tx=>{
    await lockPool(tx,principal,poolId);const approver=await project(tx,principal,poolId);requireThat(approver.grant.role==="commissioner","FORBIDDEN",403);
    const prev=await stored(tx,poolId,id);verifyPreview(prev,approver.snapshot.scope);
    await tx.execute(sql`update agent_previews set approved_by=${principal.id},approved_at=now() where id=${id} and approved_by is null`);
    return {previewId:id,approved:true};
  });
}
export async function executeAuthorized(principal:Principal,poolId:number,previewId:string,key:string):Promise<Receipt>{
  return db.transaction(async tx=>{
    await lockPool(tx,principal,poolId);
    const [prior]=await rows<{preview_id:string;response:Receipt}>(tx,sql`select preview_id,response from agent_receipts where pool_id=${poolId} and principal_id=${principal.id} and retry_key=${key}`);
    if(prior){requireThat(prior.preview_id===previewId,"IDEMPOTENCY_CONFLICT");return prior.response;}
    const prev=await stored(tx,poolId,previewId);requireThat(prev.principal_id===principal.id,"FORBIDDEN",403);
    const [used]=await rows(tx,sql`select 1 from agent_receipts where preview_id=${previewId}`);requireThat(!used,"PREVIEW_CONSUMED");
    const p=await project(tx,principal,poolId);verifyPreview(prev,p.snapshot.scope);
    if(needsApproval(prev.command)){
      requireThat(prev.approved_by,"APPROVAL_REQUIRED",403);
      requireThat((await grantFor(tx,{id:prev.approved_by},poolId,true)).role==="commissioner","APPROVAL_REQUIRED",403);
    }
    const {jobId}=await run(tx,p,principal,prev.command,true,previewId);
    const revision=(await project(tx,principal,poolId)).snapshot.scope.revision;
    const receipt:Receipt={commandId:randomUUID(),poolId,revision,status:jobId?"queued":"applied",...(jobId?{jobId}:{})};
    await tx.execute(sql`insert into agent_receipts(id,pool_id,principal_id,retry_key,preview_id,fingerprint,response)
      values(${receipt.commandId},${poolId},${principal.id},${key},${previewId},${prev.fingerprint},${JSON.stringify(receipt)}::jsonb)`);
    return receipt;
  });
}
