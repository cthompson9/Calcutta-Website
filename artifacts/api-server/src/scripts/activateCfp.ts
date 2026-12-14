import { db, closeDatabasePool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { agentCompetitionsMigration as migration } from "@workspace/db";
import { manageInstallation } from "../lib/adapters/cfp/installation";
const main = async () => {
  const [mode, tenant, previewId] = process.argv.slice(2);
  if (!["migrate", "preview", "approve", "execute"].includes(mode ?? "") || !tenant?.trim())
    throw Error("Expected migrate, preview, approve or execute followed by tenant ID");
  if (mode === "migrate") {
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(841204,46)`);
      const existing = await tx.execute(
        sql`select version from app_schema_migrations where version=${migration.version}`,
      );
      if (existing.rows.length) return;
      await tx.execute(sql.raw(migration.sql));
      await tx.execute(
        sql`insert into app_schema_migrations(version) values(${migration.version})`,
      );
    });
    console.log("Applied migration " + migration.version);
    return;
  }
  if (tenant !== process.env.CALCUTTA_AGENT_TENANT) throw Error("Tenant mismatch");
  if (mode !== "preview" && !previewId) throw Error("Expected installation preview ID");
  const result = await manageInstallation(
    { id: "transport:commissioner" },
    mode === "preview" ? "preview_installation" :
      mode === "approve" ? "approve_installation" : "execute_installation",
    { previewId, idempotencyKey: previewId },
  );
  console.log(JSON.stringify(result));
};
main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : "Activation failed");
    process.exitCode = 1;
  })
  .finally(closeDatabasePool);
