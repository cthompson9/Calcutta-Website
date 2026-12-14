import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import type { SQL } from "drizzle-orm";
import { canonicalJson } from "./publication";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function rows<T extends Record<string, unknown>>(
  tx: Pick<Tx, "execute">,
  query: SQL,
): Promise<T[]> {
  return (await tx.execute(query)).rows as T[];
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
export class CapabilityError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409,
  ) {
    super(code);
  }
}
export function requireThat(
  value: unknown,
  code: string,
  status = 409,
): asserts value {
  if (!value) throw new CapabilityError(code, status);
}
