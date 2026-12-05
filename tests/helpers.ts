// Ahmet Akif, STUDENT_NUMBER
import { type AppOptions, createApp } from "../src/app.ts";
import { createDb, migrate } from "../src/db.ts";

/**
 * Every test gets a fresh, empty database in its own temporary file.
 * (An in-memory database loses its tables after a transaction with libSQL,
 * so a temporary file is the safe choice.)
 */
export async function freshCtx(options: AppOptions = {}) {
  const file = await Deno.makeTempFile({ suffix: ".db" });
  const db = createDb(`file:${file}`);
  await migrate(db);
  const app = createApp(db, options);
  const cleanup = async () => {
    db.close();
    await Deno.remove(file).catch(() => {});
    await Deno.remove(`${file}-wal`).catch(() => {});
    await Deno.remove(`${file}-shm`).catch(() => {});
  };
  return { app, db, file, cleanup };
}

export async function freshApp(options: AppOptions = {}) {
  const { app } = await freshCtx(options);
  return app;
}

export async function registerAndLogin(
  app: ReturnType<typeof createApp>,
  email: string,
  password = "secret123",
): Promise<string> {
  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const res = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return body.token as string;
}

export async function createTask(
  app: ReturnType<typeof createApp>,
  token: string,
  payload: Record<string, unknown>,
) {
  const res = await app.request("/api/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return { res, body: await res.json() };
}
