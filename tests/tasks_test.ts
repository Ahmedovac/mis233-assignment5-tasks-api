// Ahmet Akif, STUDENT_NUMBER
import { assert, assertEquals } from "@std/assert";
import { purgeOldDone } from "../src/jobs.ts";
import { Pool } from "../src/pool.ts";
import { tasks } from "../src/schema.ts";
import { createTask, freshApp, freshCtx, registerAndLogin } from "./helpers.ts";

Deno.test("missing token on /api/tasks returns 401", async () => {
  const app = await freshApp();
  const res = await app.request("/api/tasks");
  assertEquals(res.status, 401);
  const body = await res.json();
  assertEquals(body.error, "unauthorized");
});

Deno.test("creating task with invalid status returns 400 validation failed", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "t1@example.com");
  const { res, body } = await createTask(app, token, {
    title: "Bad status task",
    status: "archived",
  });
  assertEquals(res.status, 400);
  assertEquals(body.error, "validation failed");
});

Deno.test("ownership: user B cannot read, update, or delete user A's task (404)", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const tokenA = await registerAndLogin(app, "usera@example.com");
    const tokenB = await registerAndLogin(app, "userb@example.com");

    const { body: taskA } = await createTask(app, tokenA, {
      title: "User A private task",
      priority: "high",
    });

    const getB = await app.request(`/api/tasks/${taskA.id}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    assertEquals(getB.status, 404);

    const putB = await app.request(`/api/tasks/${taskA.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenB}`,
      },
      body: JSON.stringify({ title: "Hacked", status: "done" }),
    });
    assertEquals(putB.status, 404);

    const delB = await app.request(`/api/tasks/${taskA.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${tokenB}` },
    });
    assertEquals(delB.status, 404);
  } finally {
    await cleanup();
  }
});

Deno.test("pagination and status filtering return the right page and total", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const token = await registerAndLogin(app, "page@example.com");
    // Registration creates 1 "Welcome!" (todo) task; add 2 more todo tasks -> 3 total todo
    await createTask(app, token, { title: "Task 2", status: "todo" });
    await createTask(app, token, { title: "Task 3", status: "todo" });
    await createTask(app, token, { title: "Done Task", status: "done" });

    const page2 = await app.request("/api/tasks?page=2&limit=2&status=todo", {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(page2.status, 200);
    const data = await page2.json();
    assertEquals(data.page, 2);
    assertEquals(data.limit, 2);
    assertEquals(data.total, 3);
    assertEquals(data.items.length, 1);
    assertEquals(data.items[0].title, "Task 3");

    const badQuery = await app.request("/api/tasks?limit=1000", {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(badQuery.status, 400);
  } finally {
    await cleanup();
  }
});

Deno.test("soft delete hides task from list/get and restore brings it back", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const token = await registerAndLogin(app, "soft@example.com");
    const { body: created } = await createTask(app, token, { title: "Deletable" });

    // Restore before delete is 404
    const restoreEarly = await app.request(`/api/tasks/${created.id}/restore`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(restoreEarly.status, 404);

    // Delete
    const del = await app.request(`/api/tasks/${created.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(del.status, 200);

    // Not found in GET
    const getDeleted = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(getDeleted.status, 404);

    // Restore
    const restored = await app.request(`/api/tasks/${created.id}/restore`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(restored.status, 200);

    // Found again in GET
    const getRestored = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(getRestored.status, 200);
  } finally {
    await cleanup();
  }
});

Deno.test("GET /api/me/summary returns task counts per status", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const token = await registerAndLogin(app, "summary@example.com");
    await createTask(app, token, { title: "A", status: "in-progress" });
    await createTask(app, token, { title: "B", status: "done" });
    await createTask(app, token, { title: "C", status: "done" });

    const res = await app.request("/api/me/summary", {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(res.status, 200);
    assertEquals(await res.json(), {
      todo: 1, // Welcome! task
      "in-progress": 1,
      done: 2,
      total: 4,
    });
  } finally {
    await cleanup();
  }
});

Deno.test("file upload validates missing (400), too large (413), bad type (415), and downloads PNG (200)", async () => {
  const uploadsDir = await Deno.makeTempDir();
  const { app, cleanup } = await freshCtx({ uploadsDir });
  try {
    const token = await registerAndLogin(app, "upload@example.com");
    const { body: task } = await createTask(app, token, { title: "With image" });

    // Missing file -> 400
    const emptyForm = new FormData();
    const r400 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: emptyForm,
    });
    assertEquals(r400.status, 400);

    // Too large (> 1 MB) -> 413
    const bigForm = new FormData();
    bigForm.set(
      "file",
      new File([new Uint8Array(1_000_001)], "big.png", { type: "image/png" }),
    );
    const r413 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: bigForm,
    });
    assertEquals(r413.status, 413);

    // Bad type -> 415
    const txtForm = new FormData();
    txtForm.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
    const r415 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: txtForm,
    });
    assertEquals(r415.status, 415);

    // Valid PNG upload -> 200 and download -> 200
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const okForm = new FormData();
    okForm.set("file", new File([pngBytes], "a.png", { type: "image/png" }));
    const r200 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: okForm,
    });
    assertEquals(r200.status, 200);

    const dl = await app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(dl.status, 200);
    assertEquals(dl.headers.get("content-type"), "image/png");
    assertEquals(new Uint8Array(await dl.arrayBuffer()), pngBytes);
  } finally {
    await cleanup();
    await Deno.remove(uploadsDir, { recursive: true }).catch(() => {});
  }
});

Deno.test("Deno KV cache serves hit without DB read and invalidates on update", async () => {
  const kvFile = await Deno.makeTempFile({ suffix: ".kv" });
  const kv = await Deno.openKv(kvFile);
  let dbReads = 0;
  const { app, cleanup } = await freshCtx({
    kv,
    onTaskDbRead: () => {
      dbReads += 1;
    },
  });
  try {
    const token = await registerAndLogin(app, "cache@example.com");
    const { body: task } = await createTask(app, token, { title: "Cached" });

    // First GET -> DB miss (dbReads = 1)
    const g1 = await app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(g1.status, 200);
    assertEquals(dbReads, 1);

    // Second GET -> KV hit (dbReads still 1)
    const g2 = await app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(g2.status, 200);
    assertEquals(dbReads, 1);

    // Update invalidates cache
    const upd = await app.request(`/api/tasks/${task.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Updated Title", status: "done" }),
    });
    assertEquals(upd.status, 200);

    // Third GET -> DB miss again (dbReads = 2) and fresh title
    const g3 = await app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(g3.status, 200);
    assertEquals((await g3.json()).title, "Updated Title");
    assertEquals(dbReads, 2);
  } finally {
    kv.close();
    await cleanup();
    await Deno.remove(kvFile).catch(() => {});
  }
});

Deno.test("GET /ws with invalid token returns 401", async () => {
  const app = await freshApp();
  const res = await app.request("/ws?token=bad-token");
  assertEquals(res.status, 401);
});

Deno.test("Pool limits 20 concurrent jobs to at most 3 at once", async () => {
  const pool = new Pool([1, 2, 3]);
  let active = 0;
  let maxActive = 0;
  let completed = 0;

  await Promise.all(
    Array.from({ length: 20 }, () =>
      pool.use(async () => {
        active += 1;
        if (active > maxActive) maxActive = active;
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        completed += 1;
      })),
  );

  assertEquals(completed, 20);
  assert(maxActive <= 3);
  assertEquals(maxActive, 3);
});

Deno.test("purgeOldDone deletes only done tasks older than 30 days and is idempotent", async () => {
  const { app, db, cleanup } = await freshCtx();
  try {
    await registerAndLogin(app, "cron@example.com");
    const now = Math.floor(Date.now() / 1000);
    const oldTs = now - 40 * 86_400;

    await db.db.insert(tasks).values([
      { userId: 1, title: "Old Done", status: "done", createdAt: oldTs },
      { userId: 1, title: "Recent Done", status: "done", createdAt: now },
      { userId: 1, title: "Old Todo", status: "todo", createdAt: oldTs },
    ]);

    const first = await purgeOldDone(db, 30);
    assertEquals(first, 1);

    const second = await purgeOldDone(db, 30);
    assertEquals(second, 0);

    const remaining = await db.db.select().from(tasks);
    // 1 Welcome! + Recent Done + Old Todo = 3
    assertEquals(remaining.length, 3);
  } finally {
    await cleanup();
  }
});
