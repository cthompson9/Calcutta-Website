import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { pool, runDatabaseMigrations, closeDatabasePool } from "@workspace/db";
async function run() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    !/^\/xiv_test_[a-z0-9_]+$/.test(url.pathname) ||
    process.env.XIV_TEST_DATABASE_URL !== url.toString()
  )
    throw Error("Use a new dedicated local XIV test database");
  const root = resolve(
      fileURLToPath(new URL(".", import.meta.url)),
      "../../../..",
    ),
    client = await pool.connect();
  try {
    if (
      (await client.query("select to_regclass('public.calcuttas') as t"))
        .rows[0].t
    )
      throw Error("Test database already contains a ledger");
    await client.query("begin");
    await client.query("create extension if not exists btree_gist");
    const dump = await readFile(
      join(root, "reference/schema-baseline.sql"),
      "utf8",
    );
    await client.query(
      dump
        .split(/\r?\n/)
        .filter((l) => !l.startsWith("\\") && l !== "CREATE SCHEMA public;")
        .join("\n"),
    );
    await client.query("set search_path to public");
    // This schema-only baseline already contains the structures delivered through 0030.
    const migrations = join(root, "lib/db/src/migrations");
    for (const file of await readdir(migrations)) {
      if (!/^\d{4}.*\.ts$/.test(file) || Number(file.slice(0, 4)) > 30)
        continue;
      const version = /version:\s*["']([^"']+)/.exec(
        await readFile(join(migrations, file), "utf8"),
      )?.[1];
      if (version)
        await client.query(
          "insert into app_schema_migrations(version) values($1) on conflict do nothing",
          [version],
        );
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  await runDatabaseMigrations();
}
run()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(closeDatabasePool);
