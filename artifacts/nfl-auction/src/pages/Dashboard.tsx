import { useEffect, useState, type ReactNode } from "react";
import { saleBuyerLabel } from "@/lib/auctionSaleBuyers";
import {
  useGetAuctionSummary,
  useGetPointsRubricV2,
  importDraftOrder,
  getGetAuctionSummaryQueryKey,
  getGetPointsRubricV2QueryKey,
} from "@workspace/api-client-react";
import { formatCurrency, cn } from "@/lib/utils";
import { DollarSign, Activity, Download, Loader2 } from "lucide-react";
import { useSeason } from "@/hooks/useSeason";
import { useAdminAccess } from "@/hooks/useAdminAccess";
import { useBacklinkBackShortcut } from "@/hooks/useBacklinkBackShortcut";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { parseResultSourceTarget } from "@/lib/resultSourceLinks";
import { AuctionRoom } from "@/components/auction/AuctionRoom";
import { MlbPostseasonRubric } from "@/components/auction/MlbPostseasonRubric";
import { useActiveAuction } from "@/hooks/useActiveAuction";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

function rubricRuleText(
  metric: string,
  value: number,
  multiplier: number | null,
): string {
  const points = `${value} ${value === 1 ? "point" : "points"}`;
  switch (metric) {
    case "win":
      return `${points} per regular-season win.`;
    case "tie":
      return `${points} per regular-season tie.`;
    case "pt_diff":
      return `${points} per point of adjusted point differential.`;
    case "playoff_berth":
      return `${points} for making the playoffs.`;
    case "div_round":
      return `${points} for reaching the divisional round.`;
    case "conf_round":
      return `${points} for reaching the conference championship.`;
    case "sb_berth":
      return `${points} for reaching the Super Bowl.`;
    case "win_super_bowl":
      return `${points} for winning the Super Bowl.`;
    case "marquee_pt_diff":
      return `Point differential counts ${multiplier ?? value}× for games outside Sunday 1:00–7:00 PM Eastern.`;
    default:
      return `${points}: ${metric.replaceAll("_", " ")}.`;
  }
}

// ── Page ──────────────────────────────────────────────────────────────────────

import { CfpAuctionControls } from "@/components/results/CfpAuctionControls";
import { agentApi } from "@workspace/api-client-react";
import { useQuery as useBoardQuery } from "@tanstack/react-query";

export default function Dashboard() {
  const { selectedCalcutta } = useSeason();
  if (selectedCalcutta?.competitionFormat === "CFP_POSTSEASON") {
    return <AuctionBoard poolId={selectedCalcutta.id} name={selectedCalcutta.name} />;
  }
  return <LegacyDashboard />;
}

function AuctionBoard({ poolId, name }: { poolId: number; name: string }) {
  const { adminKey } = useAdminAccess();
  const board = useBoardQuery({
    queryKey: ["public-auction", poolId],
    queryFn: async () => {
      const options = { cache: "no-store" as const, credentials: "omit" as const };
      const context = await agentApi.agentGetContext({ poolId }, options);
      return (await agentApi.agentGetAuction(context.data.scope, options)).data;
    },
    refetchInterval: query => query.state.data?.status === "live" ? 3000 : 15000,
    retry: 1,
  });
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const auction = board.data;
  const active = auction?.lots.find(l=>l.id===auction.currentLotId);
  const pot = auction?.lots.reduce((sum,l)=>sum+(l.saleCents ?? 0),0) ?? 0;
  return (
    <section className="mx-auto max-w-4xl space-y-4 p-4">
      <h1 className="text-2xl font-bold">{name} · Auction</h1>
      {board.isLoading && <p>Loading lots…</p>}
      {board.isError && <p role="alert">Auction update failed. <button className="underline" onClick={() => board.refetch()}>Retry</button></p>}
      {auction && !board.isError && <>
        <p className="capitalize">{auction.status} · {auction.lots.filter(l => l.status === "sold").length} of {auction.lots.length} sold</p>
        <div aria-live="polite" className="grid grid-cols-2 gap-4 rounded-lg border bg-muted/30 p-4 sm:grid-cols-3">
          <div><p className="text-xs uppercase text-muted-foreground">On the block</p><strong className="text-lg">{active?.name ?? (auction.status === "complete" ? "Closed" : "Awaiting nomination")}</strong></div>
          <div><p className="text-xs uppercase text-muted-foreground">Latest bid</p><strong className="text-2xl tabular-nums">{active?.currentBidCents == null ? "—" : usd.format(active.currentBidCents/100)}</strong></div>
          <div><p className="text-xs uppercase text-muted-foreground">Sold total</p><strong className="text-lg">{usd.format(pot/100)}</strong></div>
        </div>
        {adminKey ? <CfpAuctionControls key={poolId} poolId={poolId} adminKey={adminKey} onChange={()=>void board.refetch()} /> : <p className="text-sm text-muted-foreground">Unlock admin access to load consortia, open Calcutta Listener and manage bidding.</p>}
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr><th>Team</th><th>Status</th><th>Winner</th><th className="text-right">Hammer</th></tr></thead>
          <tbody>{auction.lots.map(lot => (
            <tr key={lot.id} className={lot.id === auction.currentLotId ? "border-t bg-muted" : "border-t"}>
              <th className="py-3" scope="row">{lot.name}</th>
              <td className="capitalize">{lot.id === auction.currentLotId ? "On the block" : lot.status}</td>
              <td>{lot.winners.join(" + ") || "—"}</td>
              <td className="text-right tabular-nums">{lot.saleCents == null ? "—" : usd.format(lot.saleCents / 100)}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <h2 className="font-semibold">Consortia ({auction.consortia.length})</h2>
        <div className="flex flex-wrap gap-2">{auction.consortia.map(c=><span key={c.id} className="rounded border px-3 py-1">{c.name}</span>)}{auction.consortia.length===0 && "No consortia registered yet."}</div>
      </>}
    </section>
  );
}

function LegacyDashboard() {
  const { year, setYear, selectedCalcutta } = useSeason();
  const isNflCalcutta = selectedCalcutta?.sport === "NFL";
  const isCalcuttaXiiiMlb = selectedCalcutta?.sport === "MLB" &&
    /^Calcutta XIII(?:\b|$)/i.test(selectedCalcutta.name);
  const calcuttaId = selectedCalcutta?.id;
  const summaryParams = { season: year, calcuttaId };
  const [location] = useLocation();
  const queryClient = useQueryClient();
  const { data: summary, isLoading: loadingSummary, refetch } = useGetAuctionSummary(
    summaryParams,
    { query: { enabled: !!selectedCalcutta, queryKey: getGetAuctionSummaryQueryKey(summaryParams) } },
  );
  const { data: pointsRubric } = useGetPointsRubricV2(
    { season: year, calcuttaId },
    {
      query: {
        enabled: isNflCalcutta && calcuttaId != null,
        queryKey: getGetPointsRubricV2QueryKey({ season: year, calcuttaId }),
      },
    },
  );

  const { data: activeAuction, isLoading: loadingActiveAuction, error: activeAuctionError } = useActiveAuction(selectedCalcutta?.id);

  const sourceTarget = parseResultSourceTarget(
    typeof window === "undefined" ? location : window.location.href,
  );
  useBacklinkBackShortcut(sourceTarget.teamId != null);

  const isPreview = true;
  const { adminKey } = useAdminAccess();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ ok: true; msg: string } | { ok: false; msg: string } | null>(null);

  useEffect(() => {
    if (sourceTarget.seasonYear != null && sourceTarget.seasonYear !== year) {
      setYear(sourceTarget.seasonYear);
    }
  }, [setYear, sourceTarget.seasonYear, year]);

  useEffect(() => {
    if (
      sourceTarget.teamId == null ||
      sourceTarget.seasonYear != null && sourceTarget.seasonYear !== year ||
      loadingSummary ||
      !summary ||
      !summary.auctionResults.some((result) => result.teamId === sourceTarget.teamId)
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const row = document.getElementById(`auction-result-${sourceTarget.teamId}`);
      if (!row) return;
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    loadingSummary,
    location,
    sourceTarget.seasonYear,
    sourceTarget.teamId,
    summary,
    year,
  ]);

  async function runImport() {
    if (!adminKey || !calcuttaId) return;
    setImporting(true);
    setImportResult(null);
    try {
      const result = await importDraftOrder(
        { seasonYear: year, calcuttaId },
        { headers: { Authorization: `Bearer ${adminKey}` } },
      );
      setImportResult({
        ok: true,
        msg: `Imported ${result.importedTeams} teams for ${result.seasonYear} from ${result.source}.`,
      });
      await refetch();
      queryClient.invalidateQueries({ queryKey: getGetAuctionSummaryQueryKey(summaryParams) });
    } catch (err) {
      setImportResult({
        ok: false,
        msg: err instanceof Error ? err.message : "Import failed.",
      });
    } finally {
      setImporting(false);
    }
  }

  if (loadingSummary) {
    return (
      <div className="p-4 md:p-8 space-y-8 animate-pulse">
        <div className="h-8 w-64 bg-muted mb-8" />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => <div key={i} className="h-32 bg-muted border border-border" />)}
        </div>
        <div className="h-[400px] bg-muted border border-border" />
      </div>
    );
  }

  if (!summary && isNflCalcutta) return null;
  const auctionResults = !isNflCalcutta && activeAuction?.sales?.length
    ? activeAuction.sales.map((sale) => ({
        teamId: sale.lotId,
        teamName: activeAuction.lots.find((lot) => lot.id === sale.lotId)?.displayName ?? "Unknown lot",
        draftOrder: activeAuction.lots.find((lot) => lot.id === sale.lotId)?.nominationSequence ?? null,
        winnerName: saleBuyerLabel(sale.allocations),
        bidAmount: sale.totalCents / 100,
      }))
    : summary?.auctionResults ?? [];

  return (
    <div className="space-y-5 px-4 pb-6 pt-4 md:space-y-8 md:p-8 max-w-7xl mx-auto">
      <header className={cn(
        "flex flex-col gap-4",
        isPreview ? "items-center text-center" : "md:flex-row md:items-end justify-between",
      )}>
        <div className={cn(isPreview && "flex flex-col items-center")}>
          {isPreview && (
            <img
              src="/crest-transparent.png"
              alt=""
              aria-hidden="true"
              className="mb-5 h-auto w-20 object-contain mix-blend-multiply md:w-28"
            />
          )}
          <h1
            className={cn(
              "mb-2 text-3xl md:text-5xl",
              isPreview
                ? "font-serif font-medium tracking-[-0.035em]"
                : "font-extrabold uppercase tracking-tighter",
            )}
            data-testid="text-auction-title"
          >
            Auction
          </h1>
          {isPreview ? (
            <p className="font-sans text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground md:text-sm">
              {year} auction results
            </p>
          ) : (
            <p className="text-muted-foreground font-mono text-xs md:text-sm uppercase tracking-widest">
              {year} auction
            </p>
          )}
        </div>

        {/* Admin controls */}
        <div className={cn("flex items-center gap-3 flex-wrap", isPreview && "justify-center")}>
          {adminKey && isNflCalcutta && !activeAuction && (
            <button
              onClick={() => { setImportResult(null); setConfirmOpen(true); }}
              disabled={importing}
              className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground font-mono font-bold uppercase tracking-widest text-xs hover:bg-primary/90 disabled:opacity-60 transition-colors h-9"
            >
              {importing
                ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Importing…</>
                : <><Download className="w-3.5 h-3.5" /> Pull {year} Results</>
              }
            </button>
          )}
        </div>
      </header>

      {sourceTarget.teamId != null && (
        <div className="border border-primary/30 bg-primary/5 px-3 py-2 text-xs font-mono text-muted-foreground">
          Back to Results: <kbd className="border border-border bg-background px-1.5 py-0.5 text-foreground">Ctrl + [</kbd>
        </div>
      )}

      {/* Import feedback */}
      {importResult && (
        <div className={`border px-4 py-2 text-xs font-mono ${
          importResult.ok
            ? "border-green-300 bg-green-50 text-green-800"
            : "border-destructive/40 bg-destructive/5 text-destructive"
        }`}>
          {importResult.ok ? "✓ " : "✗ "}{importResult.msg}
        </div>
      )}

      {calcuttaId && (
        <AuctionRoom
          calcuttaId={calcuttaId}
          allowPostAuctionEdits={isCalcuttaXiiiMlb}
          year={year}
          adminKey={adminKey}
          historicalSummaryRefetch={refetch}
          activeAuction={activeAuction}
           hasHistoricalResults={auctionResults.length > 0}
          isSeasonComplete={selectedCalcutta?.isComplete ?? false}
          isLoading={loadingActiveAuction}
          error={activeAuctionError}
        />
      )}

      {/* Headline Stats */}
       {!isPreview && isNflCalcutta && summary && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-0 border border-border bg-card rounded-md overflow-hidden">
          <StatCard title="Total Pot" value={formatCurrency(summary.potSize)} icon={DollarSign} className="border-b md:border-b-0 md:border-r" />
          <StatCard title="Avg Bid / Team" value={formatCurrency(summary.avgBidPerTeam)} icon={Activity} className="border-b md:border-b-0 md:border-r" />
          <StatCard
            title="$ Per Point"
            value={`$${summary.dollarsPerPoint.toFixed(2)}`}
            icon={DollarSign}
          />
        </div>
      )}

       {isNflCalcutta && pointsRubric && (
        <section className="rounded-md border border-border bg-card p-5">
          <h2 className="font-mono text-sm font-bold uppercase tracking-widest">
            Points Rubric
          </h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>Every team starts with {pointsRubric.starting_points} points.</li>
            {pointsRubric.rules
              .filter((rule) => rule.value != null)
              .map((rule) => (
                <li key={rule.metric}>
                  {rubricRuleText(rule.metric, rule.value!, rule.multiplier)}
                </li>
              ))}
          </ul>
        </section>
      )}
      {isCalcuttaXiiiMlb && <MlbPostseasonRubric />}

      <div className={cn("grid gap-8 items-start", isPreview ? "grid-cols-1" : "md:grid-cols-3")}>
         {/* Auction results */}
        <div className={cn("space-y-4", isPreview ? "" : "md:col-span-2")}>
           <div className={cn("table-scroll bg-card", isPreview ? "" : "border border-border")}>
              {isPreview ? (
                <table className="w-full text-sm font-sans border-collapse">
                  <thead className="sticky-table-header text-[9px] uppercase tracking-[0.15em] text-muted-foreground font-semibold border-b border-border">
                    <tr>
                      <th className="px-4 py-3 text-left w-16">Lot</th>
                      <th className="px-4 py-3 text-left">Club</th>
                      <th className="px-4 py-3 text-right">Buyer</th>
                      <th className="px-4 py-3 text-right w-32">Hammer</th>
                    </tr>
                  </thead>
                  <tbody>
                     {auctionResults.map((result) => (
                      <tr
                        key={result.teamId}
                        id={`auction-result-${result.teamId}`}
                        tabIndex={-1}
                        data-testid={`row-auction-result-${result.teamId}`}
                        className={`border-b border-border last:border-0 hover:bg-muted/50 transition-colors focus:outline-none ${
                          sourceTarget.teamId === result.teamId
                            ? "bg-primary/10 ring-2 ring-primary ring-inset"
                            : ""
                        }`}
                      >
                        <td className="px-4 py-3.5 text-muted-foreground font-mono">
                          {result.draftOrder != null ? String(result.draftOrder).padStart(2, "0") : "—"}
                        </td>
                        <td className="px-4 py-3.5 font-bold">{result.teamName}</td>
                        <td className="px-4 py-3.5 text-right text-muted-foreground">{result.winnerName}</td>
                        <td className="px-4 py-3.5 text-right font-bold tabular-nums">
                          {formatCurrency(result.bidAmount)}
                        </td>
                      </tr>
                    ))}
                     {auctionResults.length === 0 && (
                      <tr>
                        <td colSpan={4} className="p-8 text-center text-muted-foreground">
                          No auction results for {year} yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              ) : (
                <>
                  <div className="sticky-table-header hidden md:grid grid-cols-12 bg-muted text-muted-foreground text-xs font-mono font-bold uppercase tracking-widest px-4 py-3 border-b border-border">
                   <div className="col-span-2 text-center">Order</div>
                   <div className="col-span-4">Team</div>
                   <div className="col-span-3">Winner</div>
                   <div className="col-span-3 text-right">Bid</div>
                  </div>
                   {auctionResults.map((result) => (
                   <div
                     key={result.teamId}
                      id={`auction-result-${result.teamId}`}
                      tabIndex={-1}
                      data-testid={`row-auction-result-${result.teamId}`}
                      className={`grid grid-cols-[2rem_minmax(0,1fr)_auto] md:grid-cols-12 items-center px-4 py-3 md:py-4 border-b border-border last:border-0 scroll-mt-6 hover:bg-muted/50 transition-colors focus:outline-none ${
                        sourceTarget.teamId === result.teamId
                          ? "bg-primary/10 ring-2 ring-primary ring-inset"
                          : ""
                      }`}
                   >
                      <div className="col-span-1 row-span-2 md:col-span-2 md:row-span-1 text-center font-mono font-bold">
                       {result.draftOrder ?? "—"}
                     </div>
                      <div className="col-span-1 md:col-span-4 font-bold truncate pr-2">{result.teamName}</div>
                      <div className="col-span-1 md:col-span-3 text-xs md:text-base font-medium truncate pr-2 text-muted-foreground md:text-foreground">{result.winnerName}</div>
                      <div className="col-span-1 col-start-3 row-span-2 md:col-span-3 md:col-start-auto md:row-span-1 text-right font-mono font-bold text-base md:text-lg">
                       {formatCurrency(result.bidAmount)}
                     </div>
                   </div>
                  ))}
                   {auctionResults.length === 0 && (
                   <div className="p-8 text-center text-muted-foreground">
                      No auction results for {year} yet.
                   </div>
                  )}
                </>
              )}
          </div>
        </div>

        {/* Conference Breakdown */}
         {!isPreview && isNflCalcutta && summary && (
          <div className="space-y-4">
            <h2 className="text-xl font-bold uppercase tracking-tight flex items-center gap-2">
              <div className="w-3 h-3 bg-primary" /> Conference Splits
            </h2>
            <div className="flex flex-col gap-4">
              {summary.conferenceBreakdown.map((conf) => {
                const isAFC = conf.conference === "AFC";
                return (
                  <div
                    key={conf.conference}
                    className={`border border-border p-5 relative overflow-hidden bg-card ${
                      isAFC ? "border-t-4 border-t-afc" : "border-t-4 border-t-nfc"
                    }`}
                  >
                    <div className="flex justify-between items-end mb-6">
                      <h3 className={`text-4xl font-black ${isAFC ? "text-afc" : "text-nfc"}`}>
                        {conf.conference}
                      </h3>
                      <div className="text-right">
                        <div className="text-sm font-bold uppercase tracking-wide text-muted-foreground">Spent</div>
                        <div className="text-xl font-mono font-bold">{formatCurrency(conf.totalSpent)}</div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 mt-2">
                      <div>
                        <div className="text-[10px] font-mono font-bold text-muted-foreground uppercase tracking-widest">Teams</div>
                        <div className="font-mono text-lg">{conf.teamCount}/16</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] font-mono font-bold text-muted-foreground uppercase tracking-widest">Avg Bid</div>
                        <div className="font-mono text-lg">{formatCurrency(conf.avgBid)}</div>
                      </div>
                    </div>
                  </div>
                );
              })}
              {summary.conferenceBreakdown.length === 0 && (
                <div className="border border-dashed border-border px-5 py-12 text-center">
                  <p className="text-xs font-mono font-bold uppercase tracking-widest text-muted-foreground">
                    No conference auction data for {year}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Confirmation dialog */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="rounded-none border-border max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-mono uppercase tracking-widest">
              Overwrite {year} Auction Data?
            </AlertDialogTitle>
            <AlertDialogDescription className="font-mono text-sm space-y-2 pt-1">
              <span className="block">
                This will pull live results from AuctionPro and <strong>permanently replace</strong> all
                {" "}{year} auction data — all 32 teams, prices, and primary ownership.
              </span>
              {year >= new Date().getFullYear() && (
                <span className="block text-destructive font-semibold">
                  ⚠ {year} is the live season. This cannot be undone.
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="rounded-none font-mono uppercase tracking-widest">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-none font-mono uppercase tracking-widest bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={runImport}
            >
              Yes, Pull Results
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function StatCard({
  title,
  value,
  icon: Icon,
  className,
  valueClassName,
}: {
  title: string;
  value: ReactNode;
  icon: any;
  className?: string;
  valueClassName?: string;
}) {
  return (
    <div className={`p-6 flex flex-col gap-2 ${className}`}>
      <div className="flex items-center justify-between text-muted-foreground">
        <span className="text-xs font-mono font-bold uppercase tracking-widest">{title}</span>
        <Icon className="w-4 h-4 opacity-50" />
      </div>
      <div className={`text-3xl md:text-4xl font-mono font-black tracking-tight ${valueClassName ?? ""}`}>
        {value}
      </div>
    </div>
  );
}
