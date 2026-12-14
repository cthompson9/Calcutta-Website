import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { CfpAuctionControls } from "./CfpAuctionControls";
import { agentApi } from "@workspace/api-client-react";
import { trackerEnvelope, type Tracker } from "@workspace/api-zod";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { formatCurrency } from "@/lib/utils";
const errorCode = (e: unknown) =>
  (e as { data?: { code?: string } })?.data?.code;
const usd = (cents: number) => formatCurrency(cents / 100);
export function CfpResults({ poolId }: { poolId: number }) {
  const { adminKey } = useAdminAccess();
  const session = useMemo(() => crypto.randomUUID(), [adminKey]);
  const { data, isLoading, error, refetch } = useQuery<Tracker>({
    queryKey: ["cfp-results", poolId, session],
    staleTime: 30000,
    queryFn: async () => {
      for (let i = 0; i < 2; i++) {
        const options = {
          headers: adminKey
            ? { Authorization: "Bearer " + adminKey }
            : undefined,
          cache: "no-store" as const,
        };
        const context = await agentApi.agentGetContext({ poolId }, options);
        try {
          return trackerEnvelope.parse(
            await agentApi.agentGetResults(
              {
                poolId,
                revision: context.data.scope.revision,
                snapshotId: context.snapshotId,
              },
              options,
            ),
          );
        } catch (e) {
          if (errorCode(e) !== "STALE_CONTEXT" || i) throw e;
        }
      }
      throw Error("STALE_CONTEXT");
    },
  });
  if (isLoading)
    return (
      <p role="status" className="p-6">
        Loading playoff results…
      </p>
    );
  if (!data)
    return (
      <p role="alert" className="p-6">
        {errorCode(error) === "FORBIDDEN"
          ? "Sign in with access to this Calcutta."
          : "Playoff results are unavailable."}
      </p>
    );
  const r = data.data;
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header>
        <h1 className="text-3xl font-semibold">Calcutta XIV</h1>
        <p>2026 College Football Playoff · {usd(r.potCents)} auction pot</p>
      </header>
      <section aria-label="Valuation status">
        <p>
          Official valuation · {data.status} ·{" "}
          {new Date(data.asOf).toLocaleString()}
        </p>
        {data.warnings.map((x) => (
          <p key={x}>{x}</p>
        ))}
      </section>
      <section>
        <h2 className="mb-3 text-xl font-semibold">Playoff bracket</h2>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
          {["first_round", "quarterfinal", "semifinal", "championship"].map(
            (stage) => (
              <div key={stage}>
                <h3 className="mb-2 capitalize">{stage.replace("_", " ")}</h3>
                {r.games
                  .filter((g) => g.stage === stage)
                  .map((g) => (
                    <article
                      key={g.slotId}
                      className="mb-2 rounded-md border bg-card p-3"
                    >
                      <p className="text-xs text-muted-foreground">
                        {new Date(g.startsAt).toLocaleString("en-US", {
                          timeZone: "America/New_York",
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}{" "}
                        ET
                      </p>
                      <p className={g.winner === g.home ? "font-semibold" : ""}>
                        {g.home} {g.homeScore ?? ""}
                      </p>
                      <p className={g.winner === g.away ? "font-semibold" : ""}>
                        {g.away} {g.awayScore ?? ""}
                      </p>
                    </article>
                  ))}
              </div>
            ),
          )}
        </div>
      </section>
      <section className="overflow-x-auto">
        <h2 className="mb-2 text-xl font-semibold">Entries</h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {[
                "Seed",
                "Team",
                "Earned points",
                "Provisional points",
                "Earned value",
                "Gross MTM",
              ].map((h) => (
                <th className="p-2" key={h}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {r.entries.map((e) => (
              <tr key={e.entryId} className="border-t">
                <td className="p-2">{e.seed}</td>
                <th className="p-2">{e.team}</th>
                <td>{e.earnedPoints}</td>
                <td>{e.provisionalPoints}</td>
                <td>{usd(e.earnedCents)}</td>
                <td>
                  {e.projectedCents === null
                    ? "Unavailable"
                    : usd(e.projectedCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {r.portfolios.length > 0 && (
        <section className="overflow-x-auto">
          <h2 className="mb-2 text-xl font-semibold">
            Owner and consortium positions
          </h2>
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {[
                  "Portfolio",
                  "Positions",
                  "Cost",
                  "Earned",
                  "Gross MTM",
                  "Net MTM",
                ].map((h) => (
                  <th className="p-2" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.portfolios.map((p) => (
                <tr className="border-t" key={p.id}>
                  <th className="p-2">{p.name}</th>
                  <td>
                    {p.holdings
                      .map(
                        (h) => h.team + " " + (100 * h.share).toFixed(2) + "%",
                      )
                      .join(", ")}
                  </td>
                  <td>{usd(p.costCents)}</td>
                  <td>{usd(p.earnedCents)}</td>
                  <td>
                    {p.grossMtmCents === null
                      ? "Unavailable"
                      : usd(p.grossMtmCents)}
                  </td>
                  <td>
                    {p.netMtmCents === null
                      ? "Unavailable"
                      : usd(p.netMtmCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {adminKey && (
        <CfpAuctionControls
          key={session}
          poolId={poolId}
          adminKey={adminKey}
          onChange={() => void refetch()}
        />
      )}
      <section>
        <h2 className="mb-2 text-xl font-semibold">Scoring rubric</h2>
        {r.rules
          .filter((rule) => rule.active)
          .map((rule) => (
            <p key={rule.ruleName}>
              {rule.ruleName.replaceAll("_", " ")} · {Number(rule.value)} points
            </p>
          ))}
      </section>
      <section>
        <h2 className="mb-2 text-xl font-semibold">Awards</h2>
        {r.awards.map((a, i) => (
          <p key={i}>
            {a.teamId} · {a.ruleId.replaceAll("_", " ")} · {a.points} (
            {a.status})
          </p>
        ))}
      </section>
    </main>
  );
}
