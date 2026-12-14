import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  outputSchema,
  capabilityInputs,
  resourceNames,
  type CapabilityName,
} from "@workspace/api-zod";
import { dispatch } from "./capabilities";
import { safeError } from "./auth";
import type { Principal } from "./contracts";
const descriptions: Record<CapabilityName, string> = {
  preview_installation:
    "Preview installation of the verified Calcutta XIV configuration.",
  approve_installation: "Approve an exact installation preview.",
  execute_installation: "Execute an approved XIV installation preview.",
  list_competitions:
    "Start here to discover competitions visible to the authenticated principal, even when the user supplies a pool ID or claims a role. Use get_context to verify access.",
  get_context:
    "After list_competitions, verify access to a pool and resolve subjects, rules, revision, valuation freshness, resources and commands. Stop on FORBIDDEN.",
  get_changes:
    "Compare a prior revision or timestamp to this revision, optionally for a permitted portfolio. Specify exactly one of fromRevision and since.",
  get_entries:
    "Read entries, earned points, provisional awards and current marks.",
  get_results: "Read the tournament bracket and evidence-backed awards.",
  get_auction:
    "Read the active nomination, lot inventory, sales and consortium identities.",
  get_diagnostics: "Inspect source coverage and official model quality.",
  get_portfolio:
    "Read an authorized signed portfolio with USD cents for gross and net marks, cost and earned values.",
  analyze_scenarios:
    "Condition an authorized portfolio on its published snapshot. To ask about losing a specific game use game_loser with the team key, slotId, and number 1 for CFP. Optional opponent restricts to that matchup occurring. Sampled zero support is inconclusive.",
  analyze_bid:
    "Estimate net USD under an explicit bid and assumed total pot using the published distribution.",
  read_resource: "Read an authorized resource at the specified revision.",
  validate_competition: "Check field, topology, rules and event bindings.",
  preview_settlement:
    "Read blockers or terminal cent balances and proposed funds flow.",
  preview_command:
    "Prepare a scoped expiring command and its concrete effects.",
  approve_preview: "Commissioner authorization of an exact stored preview.",
  execute_command: "Execute an authorized preview with a stable retry key.",
  get_job: "Inspect the status of one submitted refresh or valuation job.",
};
export function registerEngineCapabilities(
  server: McpServer,
  principal: Principal,
) {
  for (const name of Object.keys(capabilityInputs) as CapabilityName[]) {
    if (
      name.endsWith("_installation") &&
      principal.id !== "transport:commissioner"
    )
      continue;
    server.registerTool(
      name,
      {
        description: descriptions[name],
        inputSchema: capabilityInputs[name],
        outputSchema: outputSchema(name).shape,
        annotations: {
          readOnlyHint:
            !["execute_command", "approve_preview", "preview_command"].includes(
              name,
            ) && !name.endsWith("_installation"),
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = outputSchema(name).parse(
            await dispatch(principal, name, args),
          );
          return {
            structuredContent: result,
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        } catch (e) {
          const { error } = safeError(e);
          return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(error) }],
          };
        }
      },
    );
  }
  server.registerResource(
    "competition-resource",
    new ResourceTemplate(
      "calcutta://pools/{poolId}/revisions/{revision}/{resource}",
      { list: undefined },
    ),
    {
      description:
        "Revision-bound tournament, ledger, rule and operating resources",
    },
    async (uri, vars) => {
      const poolId = Number(vars.poolId),
        resource = String(vars.resource);
      if (!resourceNames.some((r) => r === resource))
        throw Error("UNKNOWN_RESOURCE");
      const context = await dispatch(principal, "get_context", { poolId });
      const result = await dispatch(principal, "read_resource", {
        poolId,
        revision: String(vars.revision),
        snapshotId: context.snapshotId,
        resource,
      });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(result),
          },
        ],
      };
    },
  );
}
