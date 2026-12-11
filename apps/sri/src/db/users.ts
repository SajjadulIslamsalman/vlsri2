import { db } from './index.ts';
import { users, journalEntries, userQueries } from './schema.ts';
import { eq, desc } from 'drizzle-orm';

export async function getOrCreateUser(uid: string, email: string, displayName?: string | null, photoUrl?: string | null) {
  try {
    const result = await db.insert(users)
      .values({
        uid,
        email,
        displayName: displayName || null,
        photoUrl: photoUrl || null,
        lastLoginAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName: displayName || null,
          photoUrl: photoUrl || null,
          lastLoginAt: new Date(),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error("Database user upsert failed:", error);
    throw new Error("Database user sync failed", { cause: error });
  }
}

export async function getUserJournal(uid: string) {
  try {
    return await db.select().from(journalEntries).where(eq(journalEntries.userId, uid)).orderBy(desc(journalEntries.createdAt));
  } catch (error) {
    console.error("Database getUserJournal failed:", error);
    throw new Error("Failed to fetch journal entries", { cause: error });
  }
}

export async function addJournalEntry(uid: string, entry: {
  asset: string;
  timeframe: string;
  strategyConfluences?: string;
  entryPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  probabilityLabel?: string;
  outcome?: string;
  notes?: string;
}) {
  try {
    const result = await db.insert(journalEntries).values({
      userId: uid,
      asset: entry.asset,
      timeframe: entry.timeframe,
      strategyConfluences: entry.strategyConfluences || null,
      entryPrice: entry.entryPrice ?? null,
      stopLoss: entry.stopLoss ?? null,
      takeProfit: entry.takeProfit ?? null,
      probabilityLabel: entry.probabilityLabel || "HIGH",
      outcome: entry.outcome || "PENDING",
      notes: entry.notes || null,
    }).returning();
    return result[0];
  } catch (error) {
    console.error("Database addJournalEntry failed:", error);
    throw new Error("Failed to save journal entry", { cause: error });
  }
}

export async function logUserQuery(uid: string, queryType: string, prompt?: string) {
  try {
    await db.insert(userQueries).values({
      userId: uid,
      queryType,
      prompt: prompt ? prompt.slice(0, 500) : null,
    });
  } catch (error) {
    console.error("Database logUserQuery non-fatal error:", error);
  }
}

export async function listAllUsers() {
  try {
    return await db.select().from(users).orderBy(desc(users.lastLoginAt));
  } catch (error) {
    console.error("Database listAllUsers non-fatal error:", error);
    return [];
  }
}

