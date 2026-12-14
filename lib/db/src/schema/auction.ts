import { index, integer, jsonb, numeric, pgTable, serial, text, timestamp, uniqueIndex, unique, foreignKey, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { calcuttasTable } from "./calcuttas";
import { calcuttaEntriesTable } from "./calcuttaEntries";
import { biddersTable } from "./bidders";

export const auctionSessionsTable = pgTable("auction_sessions", {
  id: serial("id").primaryKey(),
  calcuttaId: integer("calcutta_id").notNull(),
  status: text("status").notNull().default("setup"),
  currentLotId: integer("current_lot_id"),
  revision: integer("revision").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (t) => [
  foreignKey({ name: "auction_sessions_calcutta_id_fkey", columns: [t.calcuttaId], foreignColumns: [calcuttasTable.id] }).onDelete("cascade"),
  unique("auction_sessions_calcutta_unique").on(t.calcuttaId),
  check("auction_sessions_status_check", sql`${t.status} in ('setup','live','complete')`),
]);

export const auctionLotsTable = pgTable("auction_lots", {
  id: serial("id").primaryKey(),
  auctionId: integer("auction_id").notNull(),
  externalId: text("external_id").notNull(),
  displayName: text("display_name").notNull(),
  aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  entryId: integer("entry_id").notNull(),
  status: text("status").notNull().default("available"),
  nominationId: text("nomination_id"),
  nominationSequence: integer("nomination_sequence"),
  currentBidCents: integer("current_bid_cents"),
  nominatedAt: timestamp("nominated_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: "auction_lots_auction_id_fkey", columns: [t.auctionId], foreignColumns: [auctionSessionsTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_lots_entry_id_fkey", columns: [t.entryId], foreignColumns: [calcuttaEntriesTable.id] }),
  unique("auction_lots_external_unique").on(t.auctionId, t.externalId),
  unique("auction_lots_entry_unique").on(t.auctionId, t.entryId),
  index("auction_lots_status_idx").on(t.auctionId, t.status),
  check("auction_lots_status_check", sql`${t.status} in ('available','bidding','sold')`),
  check("auction_lots_bid_check", sql`${t.currentBidCents} is null or ${t.currentBidCents} >= 0`),
]);

export const auctionConsortiaTable = pgTable("auction_consortia", {
  id: serial("id").primaryKey(),
  auctionId: integer("auction_id").notNull(),
  displayName: text("display_name").notNull(),
  aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
  bidderId: integer("bidder_id"),
  active: integer("active").notNull().default(1),
}, (t) => [
  foreignKey({ name: "auction_consortia_auction_id_fkey", columns: [t.auctionId], foreignColumns: [auctionSessionsTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_consortia_bidder_id_fkey", columns: [t.bidderId], foreignColumns: [biddersTable.id] }),
  unique("auction_consortia_name_unique").on(t.auctionId, t.displayName),
  uniqueIndex("auction_consortia_bidder_idx").on(t.auctionId, t.bidderId).where(sql`${t.bidderId} is not null`),
]);

export const auctionConsortiumOwnersTable = pgTable("auction_consortium_owners", {
  id: serial("id").primaryKey(),
  auctionId: integer("auction_id").notNull(),
  consortiumId: integer("consortium_id").notNull(),
  bidderId: integer("bidder_id").notNull(),
  share: numeric("share", { precision: 5, scale: 4 }).notNull(),
}, (t) => [
  foreignKey({ name: "auction_consortium_owners_auction_id_fkey", columns: [t.auctionId], foreignColumns: [auctionSessionsTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_consortium_owners_consortium_id_fkey", columns: [t.consortiumId], foreignColumns: [auctionConsortiaTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_consortium_owners_bidder_id_fkey", columns: [t.bidderId], foreignColumns: [biddersTable.id] }),
  uniqueIndex("auction_consortium_owners_identity_idx").on(t.auctionId, t.bidderId),
  uniqueIndex("auction_consortium_owners_consortium_idx").on(t.consortiumId, t.bidderId),
  index("auction_consortium_owners_consortium_order_idx").on(t.consortiumId, t.id),
  check("auction_consortium_owners_share_check", sql`${t.share} > 0 and ${t.share} <= 1`),
]);

export const auctionSalesTable = pgTable("auction_sales", {
  id: serial("id").primaryKey(),
  auctionId: integer("auction_id").notNull(),
  lotId: integer("lot_id").notNull(),
  totalCents: integer("total_cents").notNull(),
  source: text("source").notNull().default("manual"),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  correctedAt: timestamp("corrected_at", { withTimezone: true }),
}, (t) => [
  foreignKey({ name: "auction_sales_auction_id_fkey", columns: [t.auctionId], foreignColumns: [auctionSessionsTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_sales_lot_id_fkey", columns: [t.lotId], foreignColumns: [auctionLotsTable.id] }),
  unique("auction_sales_lot_id_key").on(t.lotId),
  check("auction_sales_positive", sql`${t.totalCents} > 0`),
]);

export const auctionSaleAllocationsTable = pgTable("auction_sale_allocations", {
  id: serial("id").primaryKey(),
  saleId: integer("sale_id").notNull(),
  consortiumId: integer("consortium_id"),
  bidderId: integer("bidder_id").notNull(),
  share: numeric("share", { precision: 9, scale: 6 }).notNull(),
  cents: integer("cents").notNull(),
}, (t) => [
  foreignKey({ name: "auction_sale_allocations_sale_id_fkey", columns: [t.saleId], foreignColumns: [auctionSalesTable.id] }).onDelete("cascade"),
  foreignKey({ name: "auction_sale_allocations_consortium_id_fkey", columns: [t.consortiumId], foreignColumns: [auctionConsortiaTable.id] }).onDelete("set null"),
  foreignKey({ name: "auction_sale_allocations_bidder_id_fkey", columns: [t.bidderId], foreignColumns: [biddersTable.id] }),
  unique("auction_sale_allocations_unique").on(t.saleId, t.bidderId),
  check("auction_sale_allocations_share", sql`${t.share} > 0 and ${t.share} <= 1`),
  check("auction_sale_allocations_cents", sql`${t.cents} > 0`),
]);

export const auctionEventsTable = pgTable("auction_events", {
  id: serial("id").primaryKey(),
  auctionId: integer("auction_id").notNull(),
  sequence: integer("sequence").notNull(),
  eventType: text("event_type").notNull(),
  idempotencyKey: text("idempotency_key"),
  nominationId: text("nomination_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ name: "auction_events_auction_id_fkey", columns: [t.auctionId], foreignColumns: [auctionSessionsTable.id] }).onDelete("cascade"),
  unique("auction_events_sequence_unique").on(t.auctionId, t.sequence),
  unique("auction_events_idempotency_unique").on(t.auctionId, t.idempotencyKey),
]);