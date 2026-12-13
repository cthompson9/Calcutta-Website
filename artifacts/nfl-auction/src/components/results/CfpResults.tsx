import { useQuery } from "@tanstack/react-query";
import { trackerEnvelope, type Tracker } from "@workspace/api-zod";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { formatCurrency } from "@/lib/utils";
async function read(name:string,input:object,key:string|null){
  const response=await fetch("/api/agent/capabilities/"+name,{method:"POST",headers:{"Content-Type":"application/json",...(key?{Authorization:"Bearer "+key}:{})},
    body:JSON.stringify(input),cache:"no-store"});
  const body=await response.json();if(!response.ok)throw Error(body.code??"REQUEST_FAILED");return body;
}
const usd=(cents:number)=>formatCurrency(cents/100);
export function CfpResults({poolId}:{poolId:number}){
  const {adminKey}=useAdminAccess();
  const {data,isLoading,error}=useQuery<Tracker>({queryKey:["cfp-results",poolId,!!adminKey],staleTime:30000,
    queryFn:async()=>{for(let i=0;i<2;i++){
      const context=await read("get_context",{poolId},adminKey);
      try{return trackerEnvelope.parse(await read("get_results",{poolId,revision:context.revision,snapshotId:context.snapshotId},adminKey));}
      catch(e){if(!(e instanceof Error)||e.message!=="STALE_CONTEXT"||i)throw e;}
    }throw Error("STALE_CONTEXT");}});
  if(isLoading)return <p role="status" className="p-6">Loading playoff results…</p>;
  if(!data)return <p role="alert" className="p-6">{error?.message==="FORBIDDEN"?"Sign in with access to this Calcutta.":"Playoff results are unavailable."}</p>;
  const r=data.data;
  return <main className="mx-auto max-w-6xl space-y-6 p-6">
    <header><h1 className="text-3xl font-semibold">Calcutta XIV</h1><p>2026 College Football Playoff · {usd(r.potCents)} auction pot</p></header>
    <section aria-label="Valuation status"><p>Official valuation · {data.status} · {new Date(data.asOf).toLocaleString()}</p>{data.warnings.map(x=><p key={x}>{x}</p>)}</section>
    <section><h2 className="mb-3 text-xl font-semibold">Playoff bracket</h2><div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
      {["first_round","quarterfinal","semifinal","championship"].map(stage=><div key={stage}><h3 className="mb-2 capitalize">{stage.replace("_"," ")}</h3>
        {r.games.filter(g=>g.stage===stage).map(g=><article key={g.slotId} className="mb-2 rounded-md border bg-card p-3">
          <p className="text-xs text-muted-foreground">{new Date(g.startsAt).toLocaleString("en-US",{timeZone:"America/New_York",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})} ET</p>
          <p className={g.winner===g.home?"font-semibold":""}>{g.home} {g.homeScore??""}</p><p className={g.winner===g.away?"font-semibold":""}>{g.away} {g.awayScore??""}</p>
        </article>)}</div>)}</div></section>
    <section className="overflow-x-auto"><h2 className="mb-2 text-xl font-semibold">Entries</h2><table className="w-full text-left text-sm"><thead><tr>
      {["Seed","Team","Earned points","Provisional points","Earned value","Gross MTM"].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>
      {r.entries.map(e=><tr key={e.entryId} className="border-t"><td className="p-2">{e.seed}</td><th className="p-2">{e.team}</th><td>{e.earnedPoints}</td><td>{e.provisionalPoints}</td>
        <td>{usd(e.earnedCents)}</td><td>{e.projectedCents===null?"Unavailable":usd(e.projectedCents)}</td></tr>)}</tbody></table></section>
    <section><h2 className="mb-2 text-xl font-semibold">Scoring rubric</h2>{r.rules.filter(rule=>rule.active).map(rule=><p key={rule.ruleName}>{rule.ruleName.replaceAll("_"," ")} · {Number(rule.value)} points</p>)}</section>
    <section><h2 className="mb-2 text-xl font-semibold">Awards</h2>{r.awards.map((a,i)=><p key={i}>{a.teamId} · {a.ruleId.replaceAll("_"," ")} · {a.points} ({a.status})</p>)}</section>
  </main>;
}
