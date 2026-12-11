import { relations } from 'drizzle-orm';
import { integer, pgTable, serial, text, timestamp, doublePrecision } from 'drizzle-orm/pg-core';

// Define the 'users' table - stores authenticated users
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID
  email: text('email').notNull(),
  displayName: text('display_name'),
  photoUrl: text('photo_url'),
  createdAt: timestamp('created_at').defaultNow(),
  lastLoginAt: timestamp('last_login_at').defaultNow(),
});

// Define the 'journal_entries' table for persistent trade logs
export const journalEntries = pgTable('journal_entries', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull(), // References Firebase UID
  asset: text('asset').notNull(),
  timeframe: text('timeframe').notNull(),
  strategyConfluences: text('strategy_confluences'),
  entryPrice: doublePrecision('entry_price'),
  stopLoss: doublePrecision('stop_loss'),
  takeProfit: doublePrecision('take_profit'),
  probabilityLabel: text('probability_label').default('HIGH'),
  outcome: text('outcome').notNull().default('PENDING'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Define the 'user_queries' table for backend AI auditing and rate tracking
export const userQueries = pgTable('user_queries', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull(),
  queryType: text('query_type').notNull(),
  prompt: text('prompt'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Relationships
export const usersRelations = relations(users, ({ many }) => ({
  journals: many(journalEntries),
  queries: many(userQueries),
}));
