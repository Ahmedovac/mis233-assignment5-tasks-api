// Ahmet Akif, STUDENT_NUMBER
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate as runMigrations } from "drizzle-orm/libsql/migrator";
import { createClient, type Client } from "@libsql/client";
import { Pool } from "./pool.ts";
import * as schema from "./schema.ts";

export type DrizzleDb = LibSQLDatabase<typeof schema>;
export type Db = ReturnType<typeof createDb>;

export interface DbOptions {
  authToken?: string;
  poolSize?: number;
  logger?: boolean;
}

/**
 * Open a pooled database connection.
 * Opens `poolSize` libSQL clients on the same database and turns on WAL + busy_timeout
 * for local file databases so concurrent reads/writes do not fail with SQLITE_BUSY.
 */
export function createDb(url: string, options: DbOptions = {}) {
  const isMemory = url === ":memory:" || url === "file::memory:";
  const isLocalFile = url.startsWith("file:") && !isMemory;
  const poolSize = isMemory ? 1 : (options.poolSize ?? 3);

  const clients: Client[] = [];
  const dbs: DrizzleDb[] = [];

  for (let i = 0; i < poolSize; i++) {
    const client = createClient({
      url,
      ...(options.authToken ? { authToken: options.authToken } : {}),
    });
    const db = drizzle(client, { schema, logger: options.logger ?? false });
    clients.push(client);
    dbs.push(db);
  }

  const pool = new Pool<DrizzleDb>(dbs);
  const initPromise = isLocalFile
    ? Promise.all(
      clients.map(async (c) => {
        await c.execute("PRAGMA journal_mode=WAL");
        await c.execute("PRAGMA busy_timeout=5000");
      }),
    )
    : Promise.resolve();

  return {
    db: dbs[0],
    client: clients[0],
    clients,
    pool,
    ready: initPromise,
    close: () => {
      for (const c of clients) c.close();
    },
  };
}

/** Run Drizzle Kit generated migrations from ./drizzle. */
export async function migrate(database: Db) {
  await database.ready;
  await runMigrations(database.db, { migrationsFolder: "./drizzle" });
}
