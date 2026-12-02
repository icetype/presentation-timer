import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const timerSessions = sqliteTable("timer_sessions", {
  code: text("code").primaryKey(),
  hostHash: text("host_hash").notNull(),
  revision: integer("revision").notNull(),
  lastRequestId: text("last_request_id"),
  stateJson: text("state_json").notNull(),
  expiresAt: integer("expires_at").notNull(),
}, table => [
  index("timer_sessions_expires_at_idx").on(table.expiresAt),
]);
