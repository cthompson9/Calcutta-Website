import { createHash } from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  matchesAdminApiKey,
  matchesMcpApiKey,
  verifyMcpOAuthAccessToken,
} from "../../../mcpOAuth";
import { rows, CapabilityError } from "../db";
import type { Principal } from "./contracts";
export const engineEnabled = () =>
  process.env.CALCUTTA_AGENT_ENABLED === "true";
export const scopedToken = (token: string) =>
  /^cal_[A-Za-z0-9_-]{43}$/.test(token);
export async function authenticate(
  token: string | undefined,
): Promise<Principal | null> {
  if (!token) return { id: "transport:public" };
  if (matchesAdminApiKey(token)) return { id: "transport:commissioner" };
  if (matchesMcpApiKey(token)) return { id: "transport:shared-reader" };
  if (scopedToken(token)) {
    const id = "credential:" + createHash("sha256").update(token).digest("hex");
    const [valid] = await rows(
      db,
      sql`select 1 from agent_pool_grants where principal_id=${id} and revoked_at is null limit 1`,
    );
    return valid ? { id } : null;
  }
  if (await verifyMcpOAuthAccessToken(token))
    return { id: "transport:oauth-reader" };
  return null;
}
export function safeError(error: unknown) {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]{2,70}$/.test(error.message)
      ? error.message
      : "REQUEST_FAILED";
  const stale = code === "STALE_CONTEXT",
    forbidden = [
      "FORBIDDEN",
      "APPROVAL_REQUIRED",
      "UNKNOWN_OR_UNAUTHORIZED_PORTFOLIO",
    ].includes(code);
  const status = forbidden
    ? 403
    : error instanceof CapabilityError
      ? error.status
      : code === "REQUEST_FAILED"
        ? 500
        : code.startsWith("INVALID") ||
            [
              "UNKNOWN_PREDICATE",
              "UNKNOWN_TEAM",
              "UNKNOWN_SLOT",
              "UNKNOWN_STAGE",
              "UNKNOWN_PREDICATE_FIELD",
            ].includes(code)
          ? 400
          : 409;
  return {
    status,
    error: {
      code,
      retryable: stale,
      recovery: stale
        ? "Read current context. Preview mutations again."
        : forbidden
          ? "Use a grant for this pool or request the required approval."
          : code === "VALUATION_NOT_CURRENT"
            ? "Read valuation diagnostics."
            : "Review the request and current pool state.",
    },
  };
}
