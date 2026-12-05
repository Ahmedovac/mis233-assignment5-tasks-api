// Ahmet Akif, STUDENT_NUMBER
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";
import { purgeOldDone } from "./jobs.ts";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
});
await migrate(db);

const kv = await Deno.openKv();

Deno.cron("purge old done tasks", "0 3 * * *", async () => {
  const removed = await purgeOldDone(db, 30);
  console.log(JSON.stringify({ job: "purge", removed }));
});

const app = createApp(db, {
  jwtSecret: config.JWT_SECRET,
  adminEmail: config.ADMIN_EMAIL,
  kv,
});

Deno.serve({ port: config.PORT }, app.fetch);
