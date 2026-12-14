import { z } from "zod/v4";
const poolId = z.number().int().positive().max(2147483647);
const id = z.string().regex(/^[1-9]\d{0,9}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const pin = { poolId, revision, snapshotId: id.nullable() };
const cents = z.number().int().min(0).max(100000000);
const bps = z.number().int().min(1).max(10000);
const alloc = z.strictObject({ consortiumId: id, basisPoints: bps });
export const agentCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("complete_auction") }),
  z.strictObject({
    kind: z.literal("add_consortium"),
    enrollOwners: z.boolean().optional(),
    name: z.string().trim().min(1).max(120),
    owners: z
      .array(z.strictObject({ bidderId: id, basisPoints: bps }))
      .min(1)
      .max(25),
  }),
  z.strictObject({
    kind: z.literal("record_sale"),
    lotId: id,
    nominationId: z.uuid(),
    totalCents: cents.positive(),
    allocations: z.array(alloc).min(1).max(8),
  }),
  z.strictObject({ kind: z.literal("record_bid"), lotId: id, nominationId: z.uuid(), totalCents: cents.positive() }),
  z.strictObject({ kind: z.literal("nominate_lot"), lotId: id }),
  z.strictObject({ kind: z.literal("approve_trade"), tradeId: id }),
  z.strictObject({
    kind: z.literal("propose_trade"),
    entryId: id,
    sellerId: id,
    buyerId: id,
    basisPoints: bps.min(100),
    totalCents: cents,
  }),
  z.strictObject({ kind: z.literal("refresh_actuals") }),
  z.strictObject({ kind: z.literal("recalculate_mtm") }),
  z.strictObject({ kind: z.literal("finalize_settlement") }),
]);
export const resourceNames = [
  "competition",
  "rules",
  "entries",
  "positions",
  "results",
  "auction",
  "valuation-status",
  "diagnostics",
  "instructions",
  "operating-skill",
] as const;
const scoped = z.strictObject(pin);
const team = z
  .string()
  .min(1)
  .max(128)
  .describe("Exact team key from get_context.teamIds");
const slotId = z
  .string()
  .min(1)
  .max(128)
  .describe("Bracket slotId from get_results");
const number = z
  .number()
  .int()
  .positive()
  .describe("Game number within the series. Use 1 for CFP.");
const child = z
  .record(z.string().max(40), z.unknown())
  .describe("One outcome predicate with a supported kind");
const condition = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("game_winner"),
    slotId,
    number,
    team,
    opponent: team.optional(),
  }),
  z.strictObject({
    kind: z.literal("game_loser"),
    slotId,
    number,
    team,
    opponent: team.optional(),
  }),
  z.strictObject({
    kind: z.literal("game_matchup"),
    slotId,
    number,
    teams: z.array(team).length(2),
  }),
  z.strictObject({ kind: z.literal("champion"), team }),
  z.strictObject({
    kind: z.literal("stage_participant"),
    team,
    stage: z.string(),
  }),
  z.strictObject({
    kind: z.literal("win_count"),
    team,
    stage: z.string().optional(),
    atLeast: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal("series_length"),
    slotId,
    atLeast: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("and"),
    clauses: z.array(child).min(1).max(16),
  }),
  z.strictObject({
    kind: z.literal("or"),
    clauses: z.array(child).min(1).max(16),
  }),
  z.strictObject({ kind: z.literal("not"), clause: child }),
]);
export const capabilityInputs = {
  list_competitions: z.strictObject({}),
  preview_installation: z.strictObject({}),
  approve_installation: z.strictObject({ previewId: z.uuid() }),
  execute_installation: z.strictObject({
    previewId: z.uuid(),
    idempotencyKey: z.string().min(8).max(128),
  }),
  get_context: z.strictObject({
    poolId,
    subject: z.string().trim().min(1).max(120).optional(),
    purpose: z
      .enum(["auction", "portfolio", "results", "analysis", "settlement"])
      .optional(),
  }),
  get_entries: scoped,
  get_results: scoped,
  get_auction: scoped,
  get_diagnostics: scoped,
  get_changes: z.strictObject({
    ...pin,
    fromRevision: revision.optional(),
    since: z.iso.datetime({ offset: true }).optional(),
    portfolioId: z
      .string()
      .regex(/^(bidder|consortium):[1-9]\d*$/)
      .optional(),
  }),
  get_portfolio: z.strictObject({
    ...pin,
    portfolioId: z.string().regex(/^(bidder|consortium):[1-9]\d*$/),
  }),
  analyze_scenarios: z.strictObject({
    ...pin,
    snapshotId: id,
    portfolioId: z.string().regex(/^(bidder|consortium):[1-9]\d*$/),
    condition: condition.optional(),
  }),
  analyze_bid: z.strictObject({
    ...pin,
    entryId: id,
    assumedPotCents: cents.positive(),
    bidCents: cents.positive(),
  }),
  read_resource: z.strictObject({ ...pin, resource: z.enum(resourceNames) }),
  validate_competition: scoped,
  preview_settlement: scoped,
  preview_command: z.strictObject({ ...pin, command: agentCommand }),
  approve_preview: z.strictObject({ poolId, previewId: z.uuid() }),
  execute_command: z.strictObject({
    poolId,
    previewId: z.uuid(),
    idempotencyKey: z.string().min(8).max(128),
  }),
  get_job: z.strictObject({ poolId, jobId: z.uuid() }),
} as const;
export type CapabilityName = keyof typeof capabilityInputs;
const rules = z.object({
  ruleName: z.string(),
  value: z.string(),
  active: z.boolean(),
});
export const trackerSchema = z.object({
  complete: z.boolean(),
  champion: z.string().nullable(),
  auctionStatus: z.string(),
  potCents: z.number().int(),
  rules: z.array(rules),
  games: z.array(
    z.object({
      slotId: z.string(),
      stage: z.string(),
      startsAt: z.string(),
      neutral: z.boolean(),
      home: z.string(),
      away: z.string(),
      winner: z.string().nullable(),
      homeScore: z.number().nullable(),
      awayScore: z.number().nullable(),
      providerEventId: z.string().nullable(),
    }),
  ),
  entries: z.array(
    z.object({
      entryId: z.number(),
      teamId: z.number(),
      team: z.string(),
      seed: z.number(),
      earnedPoints: z.number(),
      provisionalPoints: z.number(),
      earnedCents: z.number(),
      projectedCents: z.number().nullable(),
    }),
  ),
  portfolios: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      basis: z.string(),
      costCents: z.number().int(),
      grossMtmCents: z.number().int().nullable(),
      netMtmCents: z.number().int().nullable(),
      earnedCents: z.number().int(),
      holdings: z.array(
        z.object({
          entryId: z.number().int(),
          team: z.string(),
          share: z.number(),
        }),
      ),
    }),
  ),
  awards: z.array(
    z.object({
      ruleId: z.string(),
      teamId: z.string(),
      points: z.number(),
      status: z.enum(["earned", "provisional"]),
      evidence: z.array(z.string()),
    }),
  ),
});
export const agentEnvelope = z.object({
  schemaVersion: z.literal("1"),
  poolId: poolId.nullable(),
  revision: z.string().nullable(),
  snapshotId: z.string().nullable(),
  asOf: z.string(),
  status: z.string(),
  currency: z.literal("USD"),
  data: z.record(z.string(), z.unknown()),
  warnings: z.array(z.string()),
  evidenceRefs: z.array(z.string()),
});
export const trackerEnvelope = agentEnvelope.extend({ data: trackerSchema });
export const agentError = z.object({
  code: z.string(),
  retryable: z.boolean(),
  recovery: z.string(),
});
export type Tracker = z.infer<typeof trackerEnvelope>;
