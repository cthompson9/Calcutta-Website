// Commissioner CLI for single-owner consortia. Pass poolId and Name=bidderId
// pairs. Inspect the plan, then repeat with --apply and its digest.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const [pool, ...args] = process.argv.slice(2);
const poolId = Number(pool);
const token = process.env.ADMIN_API_KEY;
assert(token && Number.isSafeInteger(poolId) && poolId > 0);
const apply = args.at(-2) === "--apply" ? args.splice(-2)[1] : undefined;
assert(args.length);
let id = 0;
async function call(name, input) {
  const response = await fetch("https://thecalcutta.app/api/mcp", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({jsonrpc:"2.0",id:++id,method:"tools/call",params:{name,arguments:input}})
  });
  assert(response.ok, name+" HTTP "+response.status);
  const raw=await response.text();
  const rpc=JSON.parse(raw.split("\n").find(line=>line.startsWith("data:"))?.slice(5) ?? raw);
  const result=rpc.result?.structuredContent;
  assert(rpc.id===id && !rpc.result?.isError && result?.poolId===poolId,name+" failed. Recheck the roster before retrying.");
  return result.data;
}
async function read(){
  const {scope}=await call("get_context",{poolId});
  const board=await call("get_auction",scope);
  assert.equal(board.status,"setup");
  return {scope,board};
}
const {board}=await read();
const plan=args.map(pair=>{
  const [,name,bidder]=/^([^=]+)=([1-9]\d*)$/.exec(pair) ?? [];
  const bidderId=Number(bidder);
  const person=[...board.availableBidders,...board.roster.map(r=>({id:r.bidderId,name:r.name}))].find(b=>b.id===bidderId);
  assert(name && person,"Missing bidder for "+pair);
  return {name,bidderId,owner:person.name};
});
assert.equal(new Set(plan.map(p=>p.bidderId)).size,plan.length);
assert.equal(new Set(plan.map(p=>p.name.toLowerCase())).size,plan.length);
const digest=createHash("sha256").update(JSON.stringify([poolId,board.auctionId,plan])).digest("hex").slice(0,20);
function exists(b,p){
  const group=b.consortia.find(c=>c.name.toLowerCase()===p.name.toLowerCase());
  const owner=b.roster.find(r=>r.bidderId===p.bidderId);
  if(!group && !owner){
    assert(b.availableBidders.some(x=>x.id===p.bidderId && x.name===p.owner));
    return false;
  }
  assert(group && owner && group.id===owner.consortiumId && owner.name===p.owner && owner.basisPoints===10000,"Roster conflict for "+p.name);
  return true;
}
for(const p of plan) console.log(exists(board,p)?"Verified":"Add",p.name,p.bidderId,p.owner,"100%");
if(!apply) console.log("Plan",digest);
else {
  assert.equal(apply,digest);
  for(const p of plan){
    const next=await read();
    assert.equal(next.board.auctionId,board.auctionId);
    if(exists(next.board,p)) continue;
    const command={kind:"add_consortium",enrollOwners:true,name:p.name,owners:[{bidderId:String(p.bidderId),basisPoints:10000}]};
    const {preview}=await call("preview_command",{...next.scope,command});
    assert.deepEqual(preview.changes,["Create consortium "+p.name,p.owner+" #"+p.bidderId+" holds 10000 basis points"]);
    const ref={poolId,previewId:preview.previewId};
    await call("approve_preview",ref);
    const {receipt}=await call("execute_command",{...ref,idempotencyKey:"roster-"+digest+"-"+p.bidderId});
    console.log(p.name,receipt.commandId);
  }
  const final=await read();
  assert(plan.every(p=>exists(final.board,p)));
  console.log("Verified",plan.length,"consortia in pool",poolId);
}
