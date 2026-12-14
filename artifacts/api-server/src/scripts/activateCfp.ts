import { db, closeDatabasePool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { agentCompetitionsMigration as migration } from "@workspace/db";
import { installCfp2026 } from "../lib/adapters/cfp/seed";
const main = async () => {
  const [mode, tenant] = process.argv.slice(2);
  if (!["migrate", "activate"].includes(mode ?? "") || !tenant?.trim())
    throw Error("Expected migrate or activate followed by tenant ID");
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
  const poolId = await installCfp2026(tenant, "transport:commissioner");
  console.log(JSON.stringify({ poolId, competition: "CFP_POSTSEASON:2026" }));
};
main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : "Activation failed");
    process.exitCode = 1;
  })
  .finally(closeDatabasePool);
