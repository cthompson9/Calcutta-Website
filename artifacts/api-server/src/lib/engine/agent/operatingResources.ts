import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
export function operatingResource(
  resource: "instructions" | "operating-skill",
): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  const path =
    resource === "instructions"
      ? "AGENTS.md"
      : "skills/operate-calcutta/SKILL.md";
  for (let i = 0; i <= 8; i++) {
    const file = join(dir, "agent", path);
    if (existsSync(file)) return readFileSync(file, "utf8");
    dir = dirname(dir);
  }
  throw Error("RESOURCE_UNAVAILABLE");
}
