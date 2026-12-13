import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes,createHash,randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

const url=process.env.XIV_TEST_DATABASE_URL;
const enabled=Boolean(url);
let db,app,server,base,poolId,auctionId,lotId,buyer,seller,group,controller,memberKey,memberId,anonymousId,ctx,scope,nomination,salePreview;
const admin=()=>({Authorization:"Bearer "+process.env.ADMIN_API_KEY});
const member=()=>({Authorization:"Bearer "+memberKey});
function token(){const value="cal_"+randomBytes(32).toString("base64url");return {value,id:"credential:"+createHash("sha256").update(value).digest("hex")};}
async function api(name,args,headers=admin()){
 const res=await fetch(base+"/api/agent/capabilities/"+name,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(args)});
 return {status:res.status,body:await res.json()};
}
async function mcp(method,params,headers=admin()){
 const res=await fetch(base+"/api/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"text/event-stream, application/json",...headers},
 body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
 const text=await res.text(),line=text.split("\n").find(x=>x.startsWith("data:"));
 return JSON.parse(line?line.slice(5):text);
}
async function pin(){const x=await api("get_context",{poolId});assert.equal(x.status,200);return {poolId,revision:x.body.revision,snapshotId:x.body.snapshotId};}
async function prepare(command,headers=admin()){const x=await api("preview_command",{...await pin(),command},headers);assert.equal(x.status,200,JSON.stringify(x.body));return x.body.data.preview;}
const exec=(p,k,h=admin())=>api("execute_command",{poolId,previewId:p.previewId,idempotencyKey:k},h);
const approve=p=>api("approve_preview",{poolId,previewId:p.previewId});
before(async()=>{
 if(!enabled)return;
 const parsed=new URL(url);
 assert.ok(["127.0.0.1","localhost"].includes(parsed.hostname)&&/^\/xiv_test_[a-z0-9_]+$/.test(parsed.pathname),"A dedicated local database is required");
 process.env.DATABASE_URL=url;process.env.CALCUTTA_AGENT_ENABLED="true";
 process.env.ADMIN_API_KEY="test-"+randomUUID();process.env.MCP_API_KEY="test-"+randomUUID();
 const lib=await import("@workspace/db");db=lib.db;controller=lib.closeDatabasePool;
 await db.transaction(async tx=>{await tx.execute(sql.raw(lib.agentCompetitionsMigration.sql));});
 assert.equal((await db.execute(sql`select id from calcuttas where name='Calcutta XIV'`)).rows.length,0,"Use an empty fixture pool");
 const {installCfp2026}=await import("./adapters/cfp/seed.ts");
 poolId=await installCfp2026("fixture","transport:commissioner");assert.equal(await installCfp2026("fixture","transport:commissioner"),poolId);
 ({default:app}=await import("../app.ts"));server=await new Promise(ok=>{const s=app.listen(0,"127.0.0.1",()=>ok(s));});base="http://127.0.0.1:"+server.address().port;
 const m=token();memberKey=m.value;memberId=m.id;anonymousId=token().id;
 const ids=await db.execute(sql`insert into bidders(name) values('XIV rehearsal seller'),('XIV rehearsal buyer') returning id,name`);
 seller=ids.rows.find(x=>x.name.endsWith("seller")).id;buyer=ids.rows.find(x=>x.name.endsWith("buyer")).id;
 auctionId=(await db.execute(sql`select id from auction_sessions where calcutta_id=${poolId}`)).rows[0].id;
 lotId=(await db.execute(sql`select id from auction_lots where auction_id=${auctionId} order by id limit 1`)).rows[0].id;
 group=(await db.execute(sql`insert into auction_consortia(auction_id,display_name,bidder_id) values(${auctionId},'Rehearsal',${seller}) returning id`)).rows[0].id;
 await db.execute(sql`insert into auction_consortium_owners(auction_id,consortium_id,bidder_id,share) values(${auctionId},${group},${seller},1)`);
 await db.execute(sql`insert into agent_pool_grants(pool_id,tenant_id,principal_id,role,bidder_id) values(${poolId},'fixture',${memberId},'participant',${seller}),(${poolId},'fixture',${anonymousId},'participant',${buyer})`);
});
after(async()=>{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}if(controller)await controller();});

test("agent release rehearsal on PostgreSQL",{skip:!enabled},async t=>{
 await t.test("discovery, rules, calendar, nullable valuation and byte-equivalent MCP fallback",async()=>{
   const discovery=await api("list_competitions",{});assert.equal(discovery.body.data.competitions.length,1);
   const c=await api("get_context",{poolId});state(c);scope=await pin();
   const r=await api("get_results",scope);assert.equal(r.body.data.games.length,11);assert.equal(r.body.data.entries.length,12);
   assert.equal(r.body.data.awards.filter(a=>a.ruleId==="qf_bye").length,4);assert.ok(r.body.data.entries.every(e=>e.projectedCents===null));
   const x=await mcp("tools/call",{name:"get_results",arguments:scope});assert.deepEqual(x.result.structuredContent,r.body);
   assert.deepEqual(JSON.parse(x.result.content[0].text),r.body);
   const defs=await mcp("tools/list",{},member());assert.ok(defs.result.tools.every(d=>d.outputSchema));assert.ok(!defs.result.tools.some(d=>d.name==="create_trade"));
 });
 await t.test("principal and portfolio scope across transports and pinned resources",async()=>{
   const other=await db.execute(sql`insert into calcuttas(season_id,name,year,sport,competition_format,is_canonical)
      select season_id,'Private rehearsal',year,sport,competition_format,false from calcuttas where id=${poolId} returning id`);
   const oid=other.rows[0].id;await db.execute(sql`insert into agent_competitions(pool_id,tenant_id,adapter) values(${oid},'other','CFP_POSTSEASON:2026')`);
   assert.equal((await api("get_context",{poolId:oid},member())).status,403);
   const rpc=await mcp("tools/call",{name:"get_context",arguments:{poolId:oid}},member());assert.ok(rpc.result.isError);
   const uri="calcutta://pools/"+oid+"/revisions/"+scope.revision+"/positions";assert.ok((await mcp("resources/read",{uri},member())).error);
   assert.equal((await api("get_portfolio",{...scope,portfolioId:"bidder:"+buyer},member())).status,403);
   assert.equal((await api("get_context",{poolId,principalId:"transport:commissioner"},member())).status,400);
 });
 await t.test("nomination approval, stale and expired previews, and authorization recheck",async()=>{
   const c={kind:"nominate_lot",lotId:String(lotId)},stale=await prepare(c),expired=await prepare(c);
   await db.execute(sql`update agent_previews set expires_at=now()-interval '1 second' where id=${expired.previewId}`);
   assert.equal((await exec(expired,"expired-key")).body.code,"PREVIEW_EXPIRED");
   nomination=await prepare(c);assert.equal((await exec(nomination,"approval-key")).body.code,"APPROVAL_REQUIRED");
   assert.equal((await api("approve_preview",{poolId,previewId:nomination.previewId},member())).status,403);
   assert.equal((await approve(nomination)).status,200);assert.equal((await exec(nomination,"nominate-key")).status,200);
   assert.equal((await exec(stale,"stale-key")).body.code,"STALE_CONTEXT");
 });
 await t.test("concurrent REST and MCP execution makes one sale and returns the same receipt",async()=>{
   const auction=(await api("get_auction",await pin())).body.data;
   const lot=auction.lots.find(l=>l.id===lotId);
   salePreview=await prepare({kind:"record_sale",lotId:String(lotId),nominationId:lot.nominationId,totalCents:10005,allocations:[{consortiumId:String(group),basisPoints:10000}]});
   assert.equal((await approve(salePreview)).status,200);
   const [one,two]=await Promise.all([exec(salePreview,"one-sale-key"),mcp("tools/call",{name:"execute_command",arguments:{poolId,previewId:salePreview.previewId,idempotencyKey:"one-sale-key"}})]);
   assert.equal(one.status,200,JSON.stringify(one.body));assert.deepEqual(one.body.data.receipt,two.result.structuredContent.data.receipt);
   assert.equal((await exec(nomination,"one-sale-key")).body.code,"IDEMPOTENCY_CONFLICT");
   assert.equal((await db.execute(sql`select count(*)::int n from auction_sales where auction_id=${auctionId}`)).rows[0].n,1);
 });
 await t.test("trade proposal, signed legs and revocation",async()=>{
   const entry=(await api("get_auction",await pin())).body.data.lots.find(l=>l.id===lotId).entryId;
   const payload={kind:"propose_trade",entryId:String(entry),sellerId:String(seller),buyerId:String(buyer),basisPoints:5000,totalCents:5000};
   assert.equal((await api("preview_command",{...await pin(),command:{...payload,sellerId:String(buyer),buyerId:String(seller)}},member())).status,403);
   const preview=await prepare(payload,member());assert.equal(preview.requiresApproval,false);
   await db.execute(sql`update agent_pool_grants set revoked_at=now() where pool_id=${poolId} and principal_id=${memberId}`);
   assert.equal((await exec(preview,"participant-key",member())).status,403);
   await db.execute(sql`update agent_pool_grants set revoked_at=null where pool_id=${poolId} and principal_id=${memberId}`);
   assert.equal((await exec(preview,"participant-key",member())).status,200);
   const [pending]=(await db.execute(sql`select id,status from trades where entry_id=${entry}`)).rows;assert.equal(pending.status,"pending");
   const accept=await prepare({kind:"approve_trade",tradeId:String(pending.id)});await approve(accept);
   assert.equal((await exec(accept,"approve-trade-key")).status,200);
   const legs=(await db.execute(sql`select count(*)::int n,sum(ownership_share) as shares,sum(cost_basis) as cost from positions where trade_id=${pending.id}`)).rows[0];
   assert.equal(legs.n,2);assert.equal(Number(legs.shares),0);assert.equal(Number(legs.cost),0);
   assert.ok((await api("preview_settlement",await pin())).body.data.blockers.includes("TOURNAMENT_INCOMPLETE"));
 });
});
function state(x){assert.equal(x.status,200,JSON.stringify(x.body));assert.equal(x.body.currency,"USD");}
