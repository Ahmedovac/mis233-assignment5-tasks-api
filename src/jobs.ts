// Ahmet Akif, STUDENT_NUMBER
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "./db.ts";
import { tasks } from "./schema.ts";

/**
 * Permanently remove tasks that are in 'done' status and older than `days` days.
 * Idempotent: running twice in a row deletes nothing on the second run.
 */
export async function purgeOldDone(database: Db, days = 30): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - days * 86_400;
  const deleted = await database.pool.use((db) =>
    db
      .delete(tasks)
      .where(and(eq(tasks.status, "done"), lt(tasks.createdAt, cutoff)))
      .returning({ id: tasks.id })
  );
  return deleted.length;
}
