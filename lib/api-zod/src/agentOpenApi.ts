import { z } from "zod/v4";
import {
  agentCommand,
  agentEnvelope,
  agentError,
  capabilityInputs,
  trackerSchema,
  type CapabilityName,
} from "./agentCapabilities";
const str = z.string(),
  num = z.number(),
  int = z.number().int(),
  nullableInt = int.nullable();
const object = z.record(str, z.unknown());
const scope = z.object({
  poolId: int,
  revision: str,
  snapshotId: str.nullable(),
});
const candidate = z.object({ id: str, kind: str, name: str });
const risk = z
  .object({
    min: num,
    max: num,
    p25: num,
    median: num,
    p75: num,
    probabilityOfProfit: num,
    variance: num,
  })
  .nullable();
const distribution = {
  probability: num,
  mean: num.nullable(),
  risk,
  riskStatus: str,
};
const balance = z.object({
  bidderId: int,
  grossCents: int,
  costCents: int,
  netCents: int,
});
const receipt = z.object({
  commandId: z.uuid(),
  poolId: int,
  revision: str,
  status: z.enum(["applied", "queued"]),
  jobId: z.uuid().optional(),
  saleId: int.optional(),
});
const portfolioHolding = z.looseObject({
  entryId: int,
  team: str,
  share: num,
  earnedCents: int,
  grossMtmCents: nullableInt,
});
export const outputData = {
  preview_installation: z.object({
    previewId: z.uuid(),
    configuration: str,
    changes: z.array(str),
    expiresAt: str,
  }),
  approve_installation: z.object({
    previewId: z.uuid(),
    approved: z.literal(true),
  }),
  execute_installation: z.object({ commandId: z.uuid(), poolId: int }),
  list_competitions: z.object({
    competitions: z.array(
      z.object({ poolId: int, name: str, format: str, lifecycle: str }),
    ),
  }),
  get_context: z.looseObject({
    scope,
    name: str,
    competitionId: str,
    valuationStatus: str,
    actualsRevision: str,
    pot: num,
    portfolios: z.array(z.object({ id: str })),
    candidates: z.array(candidate),
    resources: z.array(z.object({ name: str, uri: str })),
    allowedCommands: z.array(str),
  }),
  get_changes: z.looseObject({
    coverage: str,
    priorRevision: str.nullable(),
    currentRevision: str,
    drivers: z.array(str),
    netChangeCents: nullableInt,
  }),
  get_entries: z.object({ entries: trackerSchema.shape.entries }),
  get_results: trackerSchema,
  get_auction: z.object({
    auctionId: int,
    status: str,
    revision: int,
    currentLotId: nullableInt,
    lots: z.array(
      z.object({
        id: int,
        entryId: int,
        name: str,
        status: str,
        nominationId: str.nullable(),
        saleCents: nullableInt,
        currentBidCents: nullableInt,
        winners: z.array(str),
      }),
    ),
    consortia: z.array(z.object({ id: int, name: str })),
    roster: z.array(z.object({ consortiumId: int, bidderId: int, name: str, basisPoints: int })),
    availableBidders: z.array(z.object({ id: int, name: str })),
    pendingSales: z.array(
      z.object({
        previewId: str,
        changes: z.array(str),
        expiresAt: str,
        approvedAt: str.nullable(),
      }),
    ),
  }),
  get_diagnostics: z.looseObject({
    valuationStatus: str,
    latestAttempt: object.nullable(),
    boundGames: int,
    actuals: int,
  }),
  get_portfolio: z.looseObject({
    portfolioId: str,
    costCents: int,
    grossMtmCents: nullableInt,
    netMtmCents: nullableInt,
    holdings: z.array(portfolioHolding),
  }),
  analyze_scenarios: z.looseObject({
    ...distribution,
    scope,
    status: str,
    basis: z.literal("net_mtm"),
    currency: z.literal("USD"),
    fullPayoutDistribution: z.boolean(),
  }),
  analyze_bid: z.object({
    ...distribution,
    entryId: int,
    assumedPotCents: int,
    bidCents: int,
    basis: z.literal("net_usd"),
  }),
  read_resource: object,
  validate_competition: z.object({
    valid: z.boolean(),
    entries: int,
    boundGames: int,
    rules: int,
  }),
  preview_settlement: z.object({
    potCents: int,
    blockers: z.array(str),
    balances: z.array(balance),
    transfers: z.array(
      z.object({ fromBidderId: int, toBidderId: int, cents: int }),
    ),
  }),
  preview_command: z.object({
    preview: z.object({
      scope,
      command: agentCommand,
      previewId: z.uuid(),
      requiresApproval: z.boolean(),
      changes: z.array(str),
      expiresAt: str,
    }),
  }),
  approve_preview: z.object({ previewId: z.uuid(), approved: z.literal(true) }),
  execute_command: z.object({ receipt }),
  get_job: z.object({
    job: z.object({
      id: z.uuid(),
      kind: str,
      status: str,
      detail: str.nullable(),
      requestedAt: str,
      finishedAt: str.nullable(),
    }),
  }),
} satisfies Record<CapabilityName, z.ZodType>;
export function outputSchema(name: CapabilityName) {
  return agentEnvelope.extend({ data: outputData[name] });
}
const asSchema = (schema: z.ZodType) => {
  const { $schema, ...result } = z.toJSONSchema(schema);
  return result;
};
export function buildAgentOpenApi() {
  const paths = Object.fromEntries(
    (Object.keys(capabilityInputs) as CapabilityName[]).map((name) => [
      "/agent/capabilities/" + name,
      {
        post: {
          operationId: "agent_" + name,
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: asSchema(capabilityInputs[name]) },
            },
          },
          responses: {
            "200": {
              description: "Scoped result",
              content: {
                "application/json": { schema: asSchema(outputSchema(name)) },
              },
            },
            default: {
              description: "Capability error",
              content: { "application/json": { schema: asSchema(agentError) } },
            },
          },
        },
      },
    ]),
  );
  return {
    openapi: "3.1.0",
    info: { title: "AgentCapabilities", version: "1" },
    servers: [{ url: "/api" }],
    paths,
  };
}
