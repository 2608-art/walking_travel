import { sqliteTable, text, integer, real, index, primaryKey } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const walkRoutes = sqliteTable('walk_routes', {
  routeKey: text('route_key').primaryKey(),
  response: text('response').notNull(),
  savedAt: text('saved_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});
export const busRoutes = sqliteTable('bus_routes', {
  routeKey: text('route_key').primaryKey(),
  response: text('response').notNull(),
  averageRideSeconds: integer('average_ride_seconds').notNull(),
  sampleCount: integer('sample_count').notNull().default(1),
  savedAt: text('saved_at').notNull().default(sql`CURRENT_TIMESTAMP`),
  checkedAt: text('checked_at').notNull().default(sql`CURRENT_TIMESTAMP`),
});
export const apiUsage = sqliteTable('api_usage', {
  dayKind: text('day_kind').primaryKey(),
  calls: integer('calls').notNull().default(0),
});

export const accountSessions = sqliteTable('account_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  subject: text('subject').notNull(),
  email: text('email').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('account_sessions_expiry').on(table.expiresAt)]);

export const accountLodgings = sqliteTable('account_lodgings', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  name: text('name').notNull(),
  address: text('address').notNull(),
  lat: real('lat').notNull(),
  lon: real('lon').notNull(),
  addedAt: text('added_at').notNull().default(sql`CURRENT_TIMESTAMP`),
}, table => [index('account_lodgings_owner').on(table.owner, table.addedAt)]);

export const accountLoginChallenges = sqliteTable('account_login_challenges', {
  tokenHash: text('token_hash').primaryKey(),
  nonce: text('nonce').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('account_login_challenges_expiry').on(table.expiresAt)]);

export const accountPlaceDetails = sqliteTable('account_place_details', {
  owner: text('owner').notNull(),
  placeId: text('place_id').notNull(),
  details: text('details').notNull(),
}, table => [primaryKey({columns:[table.owner, table.placeId]})]);
