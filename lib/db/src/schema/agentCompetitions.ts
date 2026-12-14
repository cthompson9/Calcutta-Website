import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { calcuttasTable } from "./calcuttas";
import { mtmSnapshotTable } from "./mtmPipeline";
import { biddersTable } from "./bidders";
import { calendarGamesTable } from "./calcuttaCalendar";
import { eventsTable } from "./events";
import { listenerSessionsTable } from "./listener";
const time = (name: string) => timestamp(name, { withTimezone: true });
export const agentCompetitionsTable = pgTable(
  "agent_competitions",
  {
    poolId: integer("pool_id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    adapter: text("adapter").notNull(),
    currentSnapshotId: integer("current_snapshot_id"),
    marketHash: text("market_hash"),
    modelHash: text("model_hash"),
    activatedAt: time("activated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("agent_competitions_pool_id_tenant_id_key").on(t.poolId, t.tenantId),
    foreignKey({
      name: "agent_competitions_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [calcuttasTable.id],
    }),
    foreignKey({
      name: "agent_competitions_current_snapshot_id_fkey",
      columns: [t.currentSnapshotId],
      foreignColumns: [mtmSnapshotTable.id],
    }),
  ],
);
export const agentInstallationPreviewsTable = pgTable(
  "agent_installation_previews",
  {
    id: uuid("id").primaryKey(),
    principalId: text("principal_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    expiresAt: time("expires_at").notNull(),
    approvedAt: time("approved_at"),
    retryKey: text("retry_key"),
    poolId: integer("pool_id"),
    receiptId: uuid("receipt_id"),
  },
  (t) => [
    unique("agent_installation_previews_receipt_id_key").on(t.receiptId),
    unique(
      "agent_installation_retry_key",
    ).on(t.principalId, t.tenantId, t.retryKey),
    foreignKey({
      name: "agent_installation_previews_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
  ],
);
export const agentRevisionHistoryTable = pgTable(
  "agent_revision_history",
  {
    poolId: integer("pool_id").notNull(),
    revision: text("revision").notNull(),
    driver: text("driver").notNull(),
    recordedAt: time("recorded_at")
      .notNull()
      .default(sql`clock_timestamp()`),
    summary: jsonb("summary").notNull(),
  },
  (t) => [
    primaryKey({
      name: "agent_revision_history_pkey",
      columns: [t.poolId, t.revision],
    }),
    index("agent_revision_history_time").on(t.poolId, t.recordedAt),
    foreignKey({
      name: "agent_revision_history_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
  ],
);
export const agentPoolGrantsTable = pgTable(
  "agent_pool_grants",
  {
    poolId: integer("pool_id").notNull(),
    tenantId: text("tenant_id").notNull(),
    principalId: text("principal_id").notNull(),
    role: text("role").notNull(),
    bidderId: integer("bidder_id"),
    revokedAt: time("revoked_at"),
  },
  (t) => [
    primaryKey({
      name: "agent_pool_grants_pkey",
      columns: [t.poolId, t.principalId],
    }),
    foreignKey({
      name: "agent_pool_grants_pool_id_tenant_id_fkey",
      columns: [t.poolId, t.tenantId],
      foreignColumns: [
        agentCompetitionsTable.poolId,
        agentCompetitionsTable.tenantId,
      ],
    }),
    foreignKey({
      name: "agent_pool_grants_bidder_id_fkey",
      columns: [t.bidderId],
      foreignColumns: [biddersTable.id],
    }),
    check(
      "agent_pool_grants_role_check",
      sql`${t.role} in ('observer','participant','commissioner')`,
    ),
    check(
      "agent_pool_grants_check",
      sql`${t.role} <> 'participant' or ${t.bidderId} is not null`,
    ),
  ],
);
export const agentGameBindingsTable = pgTable(
  "agent_game_bindings",
  {
    poolId: integer("pool_id").notNull(),
    slotKey: text("slot_key").notNull(),
    calendarGameId: integer("calendar_game_id").notNull(),
    provider: text("provider").notNull(),
    providerEventId: text("provider_event_id").notNull(),
    eventId: integer("event_id"),
  },
  (t) => [
    primaryKey({
      name: "agent_game_bindings_pkey",
      columns: [t.poolId, t.slotKey],
    }),
    unique("agent_game_bindings_calendar_game_id_key").on(t.calendarGameId),
    unique("agent_game_bindings_pool_id_provider_provider_event_id_key").on(
      t.poolId,
      t.provider,
      t.providerEventId,
    ),
    foreignKey({
      name: "agent_game_bindings_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
    foreignKey({
      name: "agent_game_bindings_calendar_game_id_fkey",
      columns: [t.calendarGameId],
      foreignColumns: [calendarGamesTable.id],
    }),
    foreignKey({
      name: "agent_game_bindings_event_id_fkey",
      columns: [t.eventId],
      foreignColumns: [eventsTable.id],
    }),
  ],
);
export const agentPreviewsTable = pgTable(
  "agent_previews",
  {
    id: uuid("id").primaryKey(),
    poolId: integer("pool_id").notNull(),
    principalId: text("principal_id").notNull(),
    revision: text("revision").notNull(),
    snapshotId: text("snapshot_id"),
    command: jsonb("command").notNull(),
    fingerprint: text("fingerprint").notNull(),
    changes: jsonb("changes").notNull(),
    expiresAt: time("expires_at").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: time("approved_at"),
  },
  (t) => [
    unique("agent_previews_id_pool_id_principal_id_key").on(
      t.id,
      t.poolId,
      t.principalId,
    ),
    foreignKey({
      name: "agent_previews_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
  ],
);
export const agentListenerRequestsTable = pgTable(
  "agent_listener_requests",
  {
    sessionId: uuid("session_id").notNull(),
    requestKey: uuid("request_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    previewId: uuid("preview_id").notNull(),
  },
  (t) => [
    primaryKey({
      name: "agent_listener_requests_pkey",
      columns: [t.sessionId, t.requestKey],
    }),
    unique("agent_listener_requests_preview_id_key").on(t.previewId),
    foreignKey({
      name: "agent_listener_requests_session_id_fkey",
      columns: [t.sessionId],
      foreignColumns: [listenerSessionsTable.id],
    }),
    foreignKey({
      name: "agent_listener_requests_preview_id_fkey",
      columns: [t.previewId],
      foreignColumns: [agentPreviewsTable.id],
    }),
  ],
);
export const agentReceiptsTable = pgTable(
  "agent_receipts",
  {
    id: uuid("id").primaryKey(),
    // Match 0067 and the composite foreign key order for Drizzle introspection.
    previewId: uuid("preview_id").notNull(),
    poolId: integer("pool_id").notNull(),
    principalId: text("principal_id").notNull(),
    retryKey: text("retry_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    response: jsonb("response").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("agent_receipts_preview_id_key").on(t.previewId),
    unique("agent_receipts_pool_id_principal_id_retry_key_key").on(
      t.poolId,
      t.principalId,
      t.retryKey,
    ),
    foreignKey({
      name: "agent_receipts_preview_id_pool_id_principal_id_fkey",
      columns: [t.previewId, t.poolId, t.principalId],
      foreignColumns: [
        agentPreviewsTable.id,
        agentPreviewsTable.poolId,
        agentPreviewsTable.principalId,
      ],
    }),
  ],
);
export const agentSettlementsTable = pgTable(
  "agent_settlements",
  {
    poolId: integer("pool_id").primaryKey(),
    balances: jsonb("balances").notNull(),
    previewId: uuid("preview_id").notNull(),
    finalizedAt: time("finalized_at").notNull().defaultNow(),
  },
  (t) => [
    unique("agent_settlements_preview_id_key").on(t.previewId),
    foreignKey({
      name: "agent_settlements_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
    foreignKey({
      name: "agent_settlements_preview_id_fkey",
      columns: [t.previewId],
      foreignColumns: [agentPreviewsTable.id],
    }),
  ],
);
export const agentJobsTable = pgTable(
  "agent_jobs",
  {
    id: uuid("id").primaryKey(),
    poolId: integer("pool_id").notNull(),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    requestedBy: text("requested_by").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: time("lease_until"),
    attempts: integer("attempts").notNull().default(0),
    requestedAt: time("requested_at").notNull().defaultNow(),
    finishedAt: time("finished_at"),
    detail: text("detail"),
  },
  (t) => [
    foreignKey({
      name: "agent_jobs_pool_id_fkey",
      columns: [t.poolId],
      foreignColumns: [agentCompetitionsTable.poolId],
    }),
    check(
      "agent_jobs_kind_check",
      sql`${t.kind} in ('refresh_actuals','recalculate_mtm')`,
    ),
    check(
      "agent_jobs_status_check",
      sql`${t.status} in ('queued','running','succeeded','failed')`,
    ),
    uniqueIndex("agent_jobs_active")
      .on(t.poolId, t.kind)
      .where(sql`${t.status} in ('queued','running')`),
  ],
);
