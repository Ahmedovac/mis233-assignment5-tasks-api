// Ahmet Akif, STUDENT_NUMBER
import { eq } from "drizzle-orm";
import { hashPassword } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, migrate } from "../src/db.ts";
import { tasks, users } from "../src/schema.ts";

const config = loadConfig();
if (config.APP_ENV === "production") {
  console.error("Refusing to run seed script in production");
  Deno.exit(1);
}

const database = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
});
await migrate(database);

const demoUsers = [
  { email: "demo@example.com", password: "password123", role: "user" as const },
  { email: "admin@example.com", password: "password123", role: "admin" as const },
];

for (const u of demoUsers) {
  const passwordHash = await hashPassword(u.password);
  await database.db
    .insert(users)
    .values({ email: u.email, passwordHash, role: u.role })
    .onConflictDoNothing();
}

const [demoUser] = await database.db
  .select()
  .from(users)
  .where(eq(users.email, "demo@example.com"));

if (demoUser) {
  const existingTasks = await database.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.userId, demoUser.id));

  if (existingTasks.length === 0) {
    const statuses = ["todo", "in-progress", "done"] as const;
    const priorities = ["low", "medium", "high"] as const;
    const seedTasks = Array.from({ length: 20 }, (_, i) => ({
      userId: demoUser.id,
      title: `Demo Task ${i + 1}`,
      description: `Seeded sample task #${i + 1}`,
      status: statuses[i % statuses.length],
      priority: priorities[i % priorities.length],
    }));
    await database.db.insert(tasks).values(seedTasks);
    console.log(`Inserted ${seedTasks.length} demo tasks for ${demoUser.email}`);
  } else {
    console.log(`Skipping tasks: ${demoUser.email} already has ${existingTasks.length}`);
  }
}

database.close();
