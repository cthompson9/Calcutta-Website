import { settleCents } from "./scoring";
import { requireThat } from "./db";
import type { Projection } from "./agent/projection";

// Signed millionths are the precision of the existing positions ledger. Floor
// each signed allocation, then distribute residual cents by remainder and ID.
export function settlementView(p: Projection) {
  requireThat(p.grant.role === "commissioner", "FORBIDDEN", 403);
  const blockers: string[] = [];
  if (!p.result.complete) blockers.push("TOURNAMENT_INCOMPLETE");
  if (p.auction.status !== "complete") blockers.push("AUCTION_INCOMPLETE");
  if (blockers.length)
    return { blockers, balances: [], transfers: [], potCents: p.potCents };
  const teamCents = settleCents(p.potCents, p.result.earnedShares);
  const balances = new Map<
    number,
    {
      bidderId: number;
      grossCents: number;
      costCents: number;
      netCents: number;
    }
  >();
  for (const entry of p.entries) {
    const holders = p.positions.filter((r) => r.entry_id === entry.id);
    const den = 1000000n;
    let shareSum = 0n,
      floorSum = 0;
    const shares = holders.map((h) => {
      const units = BigInt(Math.round(Number(h.share) * 1e6));
      shareSum += units;
      const product = BigInt(teamCents[entry.team]!) * units;
      const remainder = ((product % den) + den) % den;
      const cents = Number((product - remainder) / den);
      floorSum += cents;
      return { h, cents, remainder };
    });
    if (shareSum !== den)
      return {
        blockers: ["OWNERSHIP_INCOMPLETE"],
        balances: [],
        transfers: [],
        potCents: p.potCents,
      };
    shares.sort(
      (a, b) =>
        Number(b.remainder - a.remainder) || a.h.bidder_id - b.h.bidder_id,
    );
    const extra = teamCents[entry.team]! - floorSum;
    requireThat(extra >= 0 && extra <= shares.length, "CENT_CONSERVATION");
    shares.forEach(({ h, cents }, i) => {
      const b = balances.get(h.bidder_id) ?? {
        bidderId: h.bidder_id,
        grossCents: 0,
        costCents: 0,
        netCents: 0,
      };
      b.grossCents += cents + (i < extra ? 1 : 0);
      b.costCents += Math.round(Number(h.cost) * 100);
      b.netCents = b.grossCents - b.costCents;
      balances.set(h.bidder_id, b);
    });
  }
  const totals = [...balances.values()].sort((a, b) => a.bidderId - b.bidderId);
  requireThat(
    totals.reduce((n, b) => n + b.grossCents, 0) === p.potCents &&
      totals.reduce((n, b) => n + b.netCents, 0) === 0,
    "CENT_CONSERVATION",
  );
  const debtors = totals
    .filter((b) => b.netCents < 0)
    .map((b) => ({ id: b.bidderId, left: -b.netCents }));
  const creditors = totals
    .filter((b) => b.netCents > 0)
    .map((b) => ({ id: b.bidderId, left: b.netCents }));
  const transfers: {
    fromBidderId: number;
    toBidderId: number;
    cents: number;
  }[] = [];
  for (let i = 0, j = 0; i < debtors.length && j < creditors.length;) {
    const a = debtors[i]!,
      b = creditors[j]!,
      cents = Math.min(a.left, b.left);
    transfers.push({ fromBidderId: a.id, toBidderId: b.id, cents });
    a.left -= cents;
    b.left -= cents;
    if (!a.left) i++;
    if (!b.left) j++;
  }
  return { blockers, balances: totals, transfers, potCents: p.potCents };
}
