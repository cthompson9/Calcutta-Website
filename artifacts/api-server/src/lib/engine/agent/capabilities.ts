import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  capabilityInputs,
  agentEnvelope,
  resourceNames,
  type CapabilityName,
} from "@workspace/api-zod";
import { CFP_2026, CFP_SOURCE } from "../../adapters/cfp/config";
import { validateCompetition } from "../bracket";
import { portfolio } from "../valuation";
import { settlementView } from "../settlement";
import { settleCents } from "../scoring";
import { rows, requireThat, CapabilityError, type Tx } from "../db";
import { createAgentService } from "./service";
import { project, discovery, type Projection } from "./projection";
import {
  approvePreview,
  previewAuthorized,
  executeAuthorized,
} from "./commands";
import type { Principal, Scope, Command } from "./contracts";
import type { OutcomePredicate } from "../predicates";
import { operatingResource } from "./operatingResources";
import { readChanges } from "./history";
import { manageInstallation } from "../../adapters/cfp/installation";

const readTx = <T>(work: (tx: Tx) => Promise<T>) =>
  db.transaction(work, {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
const when = (p: Projection) =>
  p.sources.map((s) => "espn:event:" + s.provider_event_id);
async function view(tx: Tx, p: Projection) {
  const marks =
    p.snapshot.valuationStatus !== "current"
      ? []
      : await rows<{ entry_id: number; expected_share: string }>(
          tx,
          sql`select v.entry_id,v.expected_share from mtm_entry_valuation v
    join mtm_snapshot s on s.id=v.snapshot_id join calcutta_entries e on e.id=v.entry_id and e.calcutta_id=s.pool_id
    where s.pool_id=${p.pool.id} and s.id=${p.pool.current_snapshot_id} order by v.entry_id`,
        );
  const marked = new Map(
    marks.map((m) => [m.entry_id, Number(m.expected_share)]),
  );
  const finalCents = p.result.complete
    ? settleCents(p.potCents, p.result.earnedShares)
    : null;
  const entries = p.entries
    .map((e) => {
      const awards = p.result.awards.filter((a) => a.teamId === e.team);
      const earnedPoints = awards
        .filter((a) => a.status === "earned")
        .reduce((n, a) => n + a.points, 0);
      return {
        entryId: e.id,
        teamId: e.team_id,
        team: e.team,
        seed: e.seed,
        earnedPoints,
        provisionalPoints: awards
          .filter((a) => a.status === "provisional")
          .reduce((n, a) => n + a.points, 0),
        earnedCents:
          finalCents?.[e.team] ??
          Math.round(p.result.earnedShares[e.team]! * p.potCents),
        projectedCents: marked.has(e.id)
          ? Math.round(marked.get(e.id)! * p.potCents)
          : null,
      };
    })
    .sort((a, b) => a.seed - b.seed);
  const games = CFP_2026.slots.map((s) => {
    const f = p.finals.find((g) => g.slotId === s.id),
      binding = p.sources.find((b) => b.slot_key === s.id);
    const names = s.sides.map((side) =>
      "team" in side
        ? side.team
        : (p.result.winners.get(side.winnerOf) ?? "Winner of " + side.winnerOf),
    );
    return {
      slotId: s.id,
      stage: s.stage,
      startsAt: s.kickoffAt!,
      neutral: s.neutral,
      home: names[0]!,
      away: names[1]!,
      winner: f?.winner ?? null,
      homeScore: f?.scoreA ?? null,
      awayScore: f?.scoreB ?? null,
      providerEventId: binding?.provider_event_id ?? null,
    };
  });
  const portfolios = p.snapshot.portfolios.map((book) => {
    const consortium = book.id.startsWith("consortium:"),
      id = Number(book.id.split(":")[1]);
    const name = consortium
      ? p.groups.find((g) => g.id === id)?.name
      : p.visible.find((o) => o.bidder_id === id)?.name;
    const costCents = Math.round(book.cost * 100);
    const signed = (e: (typeof entries)[number]) => book.positions[e.team] ?? 0;
    const grossMtmCents =
      p.snapshot.valuationStatus === "current" && marked.size === entries.length
        ? Math.round(
            entries.reduce(
              (n, e) => n + signed(e) * marked.get(e.entryId)! * p.potCents,
              0,
            ),
          )
        : null;
    return {
      id: book.id,
      name: name ?? book.id,
      basis: consortium ? "signed_consortium_roster" : "signed_ledger",
      costCents,
      grossMtmCents,
      netMtmCents: grossMtmCents === null ? null : grossMtmCents - costCents,
      earnedCents: Math.round(
        entries.reduce((n, e) => n + signed(e) * e.earnedCents, 0),
      ),
      holdings: entries
        .filter((e) => signed(e) !== 0)
        .map((e) => ({ entryId: e.entryId, team: e.team, share: signed(e) })),
    };
  });
  return {
    complete: p.result.complete,
    champion: p.result.champion ?? null,
    auctionStatus: p.auction.status,
    potCents: p.potCents,
    rules: p.rules,
    games,
    entries,
    awards: p.result.awards,
    portfolios,
  };
}
function envelope(
  scope: Scope | null,
  data: Record<string, unknown>,
  asOf: string,
  status: string,
  warnings: readonly string[] = [],
  evidenceRefs: string[] = [],
) {
  return agentEnvelope.parse({
    schemaVersion: "1",
    poolId: scope?.poolId ?? null,
    revision: scope?.revision ?? null,
    snapshotId: scope?.snapshotId ?? null,
    asOf,
    status,
    currency: "USD",
    data,
    warnings,
    evidenceRefs,
  });
}
async function auctionView(tx: Tx, p: Projection) {
  const lots = await rows(
    tx,
    sql`select l.id,l.entry_id as "entryId",l.display_name as name,l.status,l.nomination_id as "nominationId",s.total_cents as "saleCents",l.current_bid_cents as "currentBidCents",
    array(select distinct c.display_name from auction_sale_allocations a
      join auction_consortia c on c.id=a.consortium_id and c.auction_id=l.auction_id
      where a.sale_id=s.id order by c.display_name) as winners
    from auction_lots l left join auction_sales s on s.lot_id=l.id and s.auction_id=l.auction_id where l.auction_id=${p.auction.id} order by l.id`,
  );
  const consortia = await rows(
    tx,
    sql`select id,display_name as name from auction_consortia where auction_id=${p.auction.id} and active=1 order by id`,
  );
  const bidders =
    p.grant.role === "commissioner"
      ? await rows<{ id: number; name: string }>(
          tx,
          sql`select id,name from bidders order by name,id`,
        )
      : [];
  const names = new Map(bidders.map((b) => [b.id, b.name]));
  const assigned = new Set(p.roster.map((r) => r.bidder_id));
  const pendingSales =
    p.grant.role === "commissioner"
      ? await rows(
          tx,
          sql`select p.id as "previewId",p.changes,p.expires_at as "expiresAt",p.approved_at as "approvedAt" from agent_previews p join agent_listener_requests r on r.preview_id=p.id left join agent_receipts done on done.preview_id=p.id where p.pool_id=${p.pool.id} and p.revision=${p.snapshot.scope.revision} and p.expires_at>clock_timestamp() and done.id is null order by p.expires_at limit 25`,
        )
      : [];
  return {
    auctionId: p.auction.id,
    status: p.auction.status,
    revision: p.auction.revision,
    currentLotId: p.auction.current_lot_id,
    lots,
    consortia,
    availableBidders: bidders.filter((b) => !assigned.has(b.id)),
    roster:
      p.grant.role === "commissioner"
        ? p.roster.map((r) => ({
            consortiumId: r.id,
            bidderId: r.bidder_id,
            name: names.get(r.bidder_id) ?? "Unknown",
            basisPoints: Math.round(Number(r.share) * 10000),
          }))
        : [],
    pendingSales,
  };
}
export async function dispatch(
  principal: Principal,
  name: CapabilityName,
  raw: unknown,
) {
  const parsed = capabilityInputs[name].safeParse(raw);
  requireThat(parsed.success, "INVALID_INPUT", 400);
  const args = parsed.data as Record<string, any>;
  if (name === "list_competitions")
    return envelope(
      null,
      { competitions: await discovery(principal) },
      new Date().toISOString(),
      "available",
    );
  if (
    name === "preview_installation" ||
    name === "approve_installation" ||
    name === "execute_installation"
  )
    return envelope(
      null,
      await manageInstallation(principal, name, args),
      new Date().toISOString(),
      name === "execute_installation"
        ? "applied"
        : name === "approve_installation"
          ? "approved"
          : "preview",
    );
  const pool = args.poolId as number;
  const store = {
    readAuthorized: (actor: Principal, id: number) =>
      readTx(async (tx) => (await project(tx, actor, id)).snapshot),
    previewAuthorized,
    executeAuthorized,
  };
  const service = createAgentService(store);
  if (name === "preview_command") {
    const r = await service.preview(
      principal,
      { poolId: pool, revision: args.revision, snapshotId: args.snapshotId },
      args.command as Command,
    );
    return envelope(
      r.scope,
      { preview: r },
      new Date().toISOString(),
      "preview",
    );
  }
  if (name === "approve_preview") {
    const { scope, ...data } = await approvePreview(
      principal,
      pool,
      args.previewId,
    );
    return envelope(scope, data, new Date().toISOString(), "approved");
  }
  if (name === "execute_command") {
    const receipt = await service.execute(
      principal,
      pool,
      args.previewId,
      args.idempotencyKey,
    );
    return envelope(
      { poolId: pool, revision: receipt.revision, snapshotId: null },
      { receipt },
      new Date().toISOString(),
      receipt.status,
    );
  }
  return readTx(async (tx) => {
    const p = await project(
      tx,
      principal,
      pool,
      name === "analyze_scenarios" || name === "analyze_bid",
    );
    const s = p.snapshot,
      scope = s.scope;
    if (args.revision !== undefined)
      requireThat(
        args.revision === scope.revision &&
          args.snapshotId === scope.snapshotId,
        "STALE_CONTEXT",
      );
    const emit = (
      data: Record<string, unknown>,
      status = "available",
      evidence: string[] = [],
    ) => envelope(scope, data, s.asOf, status, s.warnings, evidence);
    const adapted = createAgentService({
      ...store,
      readAuthorized: async () => s,
    });
    const resource = name === "read_resource" ? args.resource : undefined;
    if (name === "get_context") {
      const owners = p.visible.map((o) => ({
        id: "bidder:" + o.bidder_id,
        name: o.name,
        kind: "bidder",
      }));
      const subject = args.subject?.trim().toLowerCase();
      const counterparties = await rows<{
        id: string;
        name: string;
        kind: string;
      }>(
        tx,
        sql`select distinct 'bidder:'||b.id as id,b.name,'bidder' as kind from bidders b join agent_pool_grants g on g.bidder_id=b.id where g.pool_id=${pool} and g.tenant_id=${p.pool.tenant_id} and g.revoked_at is null and ${p.grant.role !== "observer"}`,
      );
      const items = [
        ...p.entries.map((e) => ({
          id: String(e.id),
          teamId: e.team_id,
          name: e.name,
          kind: "entry",
        })),
        ...owners,
        ...counterparties,
        ...p.groups.map((g) => ({
          id: "consortium:" + g.id,
          name: g.name,
          kind: "consortium",
        })),
      ];
      const candidates = subject
        ? items
            .filter(
              (x) => x.id === subject || x.name.toLowerCase().includes(subject),
            )
            .filter(
              (x, i, a) =>
                a.findIndex((y) => y.id === x.id && y.kind === x.kind) === i,
            )
        : [];
      return emit(
        {
          ...(await adapted.getContext(principal, pool)),
          analysis: {
            history:
              "Use get_changes once with since (ISO timestamp) and portfolioId. Missing prior marks preclude dollar attribution.",
            scenarios:
              s.valuationStatus === "current"
                ? "Use analyze_scenarios once for conditional portfolio value. Specify portfolioId, scope, and condition {kind: game_loser or game_winner, team, slotId, number: 1}. The returned mean is net USD. Probability includes the game and the selected result."
                : "Conditional valuation requires a current published mark.",
          },
          authenticatedBidderId:
            p.grant.bidder_id === null ? null : "bidder:" + p.grant.bidder_id,
          rules: p.rules,
          auctionStatus: p.auction.status,
          candidates,
          upcoming: CFP_2026.slots
            .filter((slot) => !p.result.winners.has(slot.id))
            .map((slot) => ({ id: slot.id, startsAt: slot.kickoffAt }))
            .slice(0, 4),
          resources: resourceNames.map((r) => ({
            name: r,
            uri:
              "calcutta://pools/" +
              pool +
              "/revisions/" +
              scope.revision +
              "/" +
              r,
          })),
          allowedCommands: s.capabilities.filter((c) => c !== "read"),
        },
        s.valuationStatus,
        [CFP_SOURCE],
      );
    }
    if (name === "get_changes") {
      requireThat(
        Boolean(args.since) !== Boolean(args.fromRevision),
        "INVALID_HISTORY_RANGE",
        400,
      );
      return emit(await readChanges(tx, p, args), s.valuationStatus);
    }
    if (name === "get_results" || resource === "results")
      return emit(await view(tx, p), s.valuationStatus, when(p));
    if (name === "get_entries" || resource === "entries")
      return emit({ entries: (await view(tx, p)).entries });
    if (name === "get_auction" || resource === "auction")
      return emit(await auctionView(tx, p));
    if (name === "get_portfolio") {
      const portfolio = s.portfolios.find((o) => o.id === args.portfolioId);
      requireThat(portfolio, "UNKNOWN_OR_UNAUTHORIZED_PORTFOLIO", 404);
      const projection = await view(tx, p),
        costCents = Math.round(portfolio.cost * 100);
      const holdings = projection.entries
        .filter((e) => Object.hasOwn(portfolio.positions, e.team))
        .map((e) => ({
          entryId: e.entryId,
          team: e.team,
          share: portfolio.positions[e.team]!,
          grossMtmCents:
            e.projectedCents === null
              ? null
              : Math.round(e.projectedCents * portfolio.positions[e.team]!),
          earnedCents: Math.round(e.earnedCents * portfolio.positions[e.team]!),
        }));
      const grossMtmCents = projection.portfolios.find(
        (x) => x.id === portfolio.id,
      )!.grossMtmCents;
      return emit(
        {
          portfolioId: portfolio.id,
          basis: portfolio.id.startsWith("consortium:")
            ? "signed_consortium_roster"
            : "signed_ledger",
          costCents,
          grossMtmCents,
          netMtmCents:
            grossMtmCents === null ? null : grossMtmCents - costCents,
          holdings,
        },
        s.valuationStatus,
      );
    }
    if (name === "analyze_scenarios")
      return emit(
        await adapted.analyze(principal, {
          ...scope,
          snapshotId: args.snapshotId,
          portfolioId: args.portfolioId,
          condition: args.condition as OutcomePredicate | undefined,
        }),
        s.valuationStatus,
      );
    if (name === "analyze_bid") {
      requireThat(
        s.distribution && s.valuationStatus === "current",
        "VALUATION_NOT_CURRENT",
      );
      const entry = p.entries.find((e) => String(e.id) === args.entryId);
      requireThat(entry, "INVALID_ENTRY", 400);
      return emit({
        entryId: entry.id,
        assumedPotCents: args.assumedPotCents,
        bidCents: args.bidCents,
        basis: "net_usd",
        ...portfolio(
          s.distribution,
          CFP_2026.teams.map((t) => t.id),
          { [entry.team]: 1 },
          args.assumedPotCents / 100,
          args.bidCents / 100,
        ),
        riskStatus:
          s.distribution.kind === "exact" ? "exact_under_model" : "estimated",
      });
    }
    if (name === "preview_settlement") {
      if (p.grant.role !== "commissioner") {
        const blockers = [
          ...(!p.result.complete ? ["TOURNAMENT_INCOMPLETE"] : []),
          ...(p.auction.status !== "complete" ? ["AUCTION_INCOMPLETE"] : []),
        ];
        requireThat(blockers.length, "FORBIDDEN", 403);
        return emit({
          potCents: p.potCents,
          blockers,
          balances: [],
          transfers: [],
        });
      }
      return emit(settlementView(p));
    }
    if (name === "validate_competition") {
      validateCompetition(CFP_2026);
      return emit({
        valid: p.sources.length === 11,
        entries: p.entries.length,
        boundGames: p.sources.length,
        rules: p.parsedRules.length,
      });
    }
    if (name === "get_job") {
      const [job] = await rows(
        tx,
        sql`select id,kind,status,detail,requested_at as "requestedAt",finished_at as "finishedAt" from agent_jobs where id=${args.jobId}
      and pool_id=${pool} and (requested_by=${principal.id} or ${p.grant.role === "commissioner"})`,
      );
      requireThat(job, "JOB_UNAVAILABLE", 404);
      return emit({ job });
    }
    if (name === "get_diagnostics" || resource === "diagnostics") {
      const [mark] = await rows(
        tx,
        sql`select id,as_of,status,method_version,diagnostics from mtm_snapshot where pool_id=${pool} and method_version='cfp-2026-v1' order by id desc limit 1`,
      );
      return emit(
        {
          valuationStatus: s.valuationStatus,
          latestAttempt: mark ?? null,
          boundGames: p.sources.length,
          actuals: p.finals.length,
        },
        s.valuationStatus,
        when(p),
      );
    }
    if (resource === "rules") return emit({ rules: p.rules });
    if (resource === "instructions" || resource === "operating-skill")
      return emit({
        content: operatingResource(resource),
        mimeType: "text/markdown",
      });
    if (
      resource === "competition" ||
      resource === "positions" ||
      resource === "valuation-status"
    )
      return emit({
        resource,
        data: (await adapted.readResource(principal, scope, resource)).data,
      });
    throw new CapabilityError("UNKNOWN_CAPABILITY", 404);
  });
}
