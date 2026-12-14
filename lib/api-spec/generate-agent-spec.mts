import { writeFile } from "node:fs/promises";
import { buildAgentOpenApi } from "../api-zod/src/agentOpenApi.ts";
await writeFile(
  new URL("./agent.openapi.json", import.meta.url),
  JSON.stringify(buildAgentOpenApi(), null, 2) + "\n",
);
