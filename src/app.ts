// Ahmet Akif, STUDENT_NUMBER
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { and, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type AppEnv,
  checkPassword,
  hashPassword,
  requireAuth,
  requireRole,
  signToken,
  verifyToken,
} from "./auth.ts";
import type { Db } from "./db.ts";
import { type Task, tasks, users } from "./schema.ts";

export interface AppOptions {
  jwtSecret?: string;
  adminEmail?: string;
  kv?: Deno.Kv;
  uploadsDir?: string;
  onTaskDbRead?: () => void;
  onWelcomeTaskHook?: () => void;
}

const StatusEnum = z.enum(["todo", "in-progress", "done"]);
const PriorityEnum = z.enum(["low", "medium", "high"]);

const ErrorSchema = z.object({
  error: z.string(),
  issues: z.array(z.unknown()).optional(),
  requestId: z.string().optional(),
});

const CredentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(8),
});

const TaskBodySchema = z.object({
  title: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  status: StatusEnum.default("todo"),
  priority: PriorityEnum.default("medium"),
  dueDate: z.string().max(40).nullable().optional(),
});

const TaskSchema = z.object({
  id: z.number(),
  userId: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  status: StatusEnum,
  priority: PriorityEnum,
  createdAt: z.number(),
  dueDate: z.string().nullable(),
  deletedAt: z.number().nullable(),
  attachment: z.string().nullable(),
});

const TaskQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: StatusEnum.optional(),
});

const IdParamSchema = z.object({
  id: z.coerce.number().int().min(1),
});

interface AttachmentMeta {
  filename: string;
  contentType: string;
}

/** Build the whole application around a database, so tests can give it their own. */
export function createApp(database: Db, options: AppOptions = {}) {
  const uploadsDir = options.uploadsDir ?? "./uploads";
  const kv = options.kv;

  // Per-app login rate limiter (Bonus 15): email -> { n, reset }
  const loginFails = new Map<string, { n: number; reset: number }>();
  const MAX_FAILS = 5;
  const WINDOW_MS = 60_000;

  function remainingLockSeconds(email: string): number {
    const entry = loginFails.get(email);
    if (!entry) return 0;
    const now = Date.now();
    if (entry.reset <= now) {
      loginFails.delete(email);
      return 0;
    }
    if (entry.n >= MAX_FAILS) {
      return Math.max(1, Math.ceil((entry.reset - now) / 1000));
    }
    return 0;
  }

  function recordLoginFailure(email: string) {
    const now = Date.now();
    const entry = loginFails.get(email);
    if (!entry || entry.reset <= now) {
      loginFails.set(email, { n: 1, reset: now + WINDOW_MS });
    } else {
      entry.n += 1;
    }
  }

  // Per-user WebSocket connections (Bonus 13)
  const wsClients = new Map<number, Set<WebSocket>>();

  function notifyUser(userId: number, type: string, task: Task) {
    const sockets = wsClients.get(userId);
    if (!sockets || sockets.size === 0) return;
    const payload = JSON.stringify({ type, task });
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  }

  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: "validation failed",
            issues: result.error.issues,
            requestId: c.get("requestId"),
          },
          400,
        );
      }
    },
  });

  // Bonus 10: Request ID + single JSON log line per request (never logs bodies/tokens)
  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const start = performance.now();
    await next();
    c.header("x-request-id", requestId);
    console.log(
      JSON.stringify({
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - start),
      }),
    );
  });

  // Bonus 8: OpenAPI Bearer security scheme & document + Swagger UI
  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: { title: "Tasks API", version: "1.0.0" },
  });

  app.get("/docs", (c) => {
    const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Tasks API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      SwaggerUIBundle({ url: "/openapi.json", dom_id: "#swagger-ui" });
    </script>
  </body>
</html>`;
    return c.html(html);
  });

  // R1 & Bonus 11: Health & readiness endpoints
  app.openapi(
    createRoute({
      method: "get",
      path: "/health",
      responses: {
        200: {
          description: "Service is up",
          content: { "application/json": { schema: z.object({ ok: z.boolean() }) } },
        },
      },
    }),
    (c) => c.json({ ok: true }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/healthz",
      responses: {
        200: {
          description: "Liveness probe",
          content: { "application/json": { schema: z.object({ ok: z.boolean() }) } },
        },
      },
    }),
    (c) => c.json({ ok: true }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/readyz",
      responses: {
        200: {
          description: "Database is ready",
          content: { "application/json": { schema: z.object({ ready: z.boolean() }) } },
        },
        503: {
          description: "Database is not ready",
          content: { "application/json": { schema: z.object({ ready: z.boolean() }) } },
        },
      },
    }),
    async (c) => {
      try {
        await database.pool.use((db) => db.run(sql`SELECT 1`));
        return c.json({ ready: true }, 200);
      } catch {
        return c.json({ ready: false }, 503);
      }
    },
  );

  // Bonus 13: WebSocket live updates
  app.get("/ws", async (c) => {
    const token = c.req.query("token") ?? "";
    const verified = await verifyToken(token, options.jwtSecret);
    if (verified === null) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    const { socket, response } = Deno.upgradeWebSocket(c.req.raw);
    socket.onopen = () => {
      let set = wsClients.get(verified.userId);
      if (!set) {
        set = new Set();
        wsClients.set(verified.userId, set);
      }
      set.add(socket);
    };
    socket.onclose = () => {
      const set = wsClients.get(verified.userId);
      if (set) {
        set.delete(socket);
        if (set.size === 0) wsClients.delete(verified.userId);
      }
    };
    return response;
  });

  // R3 + Bonus 2 + Bonus 9: Register (transactional user + welcome task)
  app.openapi(
    createRoute({
      method: "post",
      path: "/auth/register",
      request: {
        body: {
          required: true,
          content: { "application/json": { schema: CredentialsSchema } },
        },
      },
      responses: {
        201: {
          description: "User registered",
          content: {
            "application/json": {
              schema: z.object({
                id: z.number(),
                email: z.string(),
                role: z.enum(["user", "admin"]),
              }),
            },
          },
        },
        400: {
          description: "Validation failed",
          content: { "application/json": { schema: ErrorSchema } },
        },
        409: {
          description: "Email already taken",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const { email, password } = c.req.valid("json");
      const existing = await database.pool.use((db) =>
        db.select({ id: users.id }).from(users).where(eq(users.email, email))
      );
      if (existing.length > 0) {
        return c.json(
          { error: "email already taken", requestId: c.get("requestId") },
          409,
        );
      }

      const passwordHash = await hashPassword(password);
      const role = options.adminEmail &&
          email.toLowerCase() === options.adminEmail.toLowerCase()
        ? "admin"
        : "user";

      const created = await database.pool.use((db) =>
        db.transaction(async (tx) => {
          const [user] = await tx
            .insert(users)
            .values({ email, passwordHash, role })
            .returning({ id: users.id, email: users.email, role: users.role });
          options.onWelcomeTaskHook?.();
          await tx.insert(tasks).values({
            userId: user.id,
            title: "Welcome!",
            status: "todo",
            priority: "medium",
          });
          return user;
        })
      );

      return c.json(created, 201);
    },
  );

  // R3 + Bonus 7 + Bonus 15: Login with JWT and rate limit
  app.openapi(
    createRoute({
      method: "post",
      path: "/auth/login",
      request: {
        body: {
          required: true,
          content: { "application/json": { schema: CredentialsSchema } },
        },
      },
      responses: {
        200: {
          description: "Login succeeded",
          content: { "application/json": { schema: z.object({ token: z.string() }) } },
        },
        400: {
          description: "Validation failed",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Invalid credentials",
          content: { "application/json": { schema: ErrorSchema } },
        },
        429: {
          description: "Too many failed login attempts",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const { email, password } = c.req.valid("json");
      const retryAfter = remainingLockSeconds(email);
      if (retryAfter > 0) {
        c.header("Retry-After", String(retryAfter));
        return c.json(
          { error: "too many failed login attempts", requestId: c.get("requestId") },
          429,
        );
      }

      const [user] = await database.pool.use((db) =>
        db.select().from(users).where(eq(users.email, email))
      );

      if (!user || !(await checkPassword(password, user.passwordHash))) {
        recordLoginFailure(email);
        return c.json(
          { error: "invalid email or password", requestId: c.get("requestId") },
          401,
        );
      }

      loginFails.delete(email);
      const token = await signToken(user.id, user.role, options.jwtSecret);
      return c.json({ token }, 200);
    },
  );

  // Protect all /api/* routes with JWT auth
  app.use("/api/*", requireAuth(options.jwtSecret));

  // Bonus 3: Single GROUP BY summary query
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/me/summary",
      security: [{ Bearer: [] }],
      responses: {
        200: {
          description: "Task counts by status",
          content: {
            "application/json": {
              schema: z.object({
                todo: z.number(),
                "in-progress": z.number(),
                done: z.number(),
                total: z.number(),
              }),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const rows = await database.pool.use((db) =>
        db
          .select({ status: tasks.status, n: count() })
          .from(tasks)
          .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
          .groupBy(tasks.status)
      );

      const summary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
      for (const row of rows) {
        summary[row.status] = Number(row.n);
        summary.total += Number(row.n);
      }
      return c.json(summary, 200);
    },
  );

  // Bonus 9: Admin-only route
  app.use("/api/admin/*", requireRole("admin"));
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/admin/users",
      security: [{ Bearer: [] }],
      responses: {
        200: {
          description: "List all users (admin only)",
          content: {
            "application/json": {
              schema: z.object({
                users: z.array(
                  z.object({
                    id: z.number(),
                    email: z.string(),
                    role: z.enum(["user", "admin"]),
                    createdAt: z.number(),
                  }),
                ),
              }),
            },
          },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        403: {
          description: "Forbidden",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const list = await database.pool.use((db) =>
        db
          .select({
            id: users.id,
            email: users.email,
            role: users.role,
            createdAt: users.createdAt,
          })
          .from(users)
      );
      return c.json({ users: list }, 200);
    },
  );

  const ownActive = (id: number, userId: number) =>
    and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

  // R4 + R6 + Bonus 2: List tasks with pagination and status filter
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/tasks",
      security: [{ Bearer: [] }],
      request: { query: TaskQuerySchema },
      responses: {
        200: {
          description: "Paginated task list",
          content: {
            "application/json": {
              schema: z.object({
                items: z.array(TaskSchema),
                page: z.number(),
                limit: z.number(),
                total: z.number(),
              }),
            },
          },
        },
        400: {
          description: "Bad query parameters",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { page, limit, status } = c.req.valid("query");
      const where = status
        ? and(eq(tasks.userId, userId), isNull(tasks.deletedAt), eq(tasks.status, status))
        : and(eq(tasks.userId, userId), isNull(tasks.deletedAt));

      const [items, totalRows] = await database.pool.use((db) =>
        Promise.all([
          db.select().from(tasks).where(where).limit(limit).offset((page - 1) * limit),
          db.select({ n: count() }).from(tasks).where(where),
        ])
      );

      return c.json({ items, page, limit, total: Number(totalRows[0]?.n ?? 0) }, 200);
    },
  );

  // R4 + Bonus 13: Create task
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/tasks",
      security: [{ Bearer: [] }],
      request: {
        body: {
          required: true,
          content: { "application/json": { schema: TaskBodySchema } },
        },
      },
      responses: {
        201: {
          description: "Task created",
          content: { "application/json": { schema: TaskSchema } },
        },
        400: {
          description: "Validation failed",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const body = c.req.valid("json");
      const [created] = await database.pool.use((db) =>
        db
          .insert(tasks)
          .values({
            userId,
            title: body.title,
            description: body.description ?? null,
            status: body.status,
            priority: body.priority,
            dueDate: body.dueDate ?? null,
          })
          .returning()
      );
      notifyUser(userId, "created", created);
      return c.json(created, 201);
    },
  );

  // R4 + Bonus 2 + Bonus 16: Get single task (with Deno KV cache)
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/tasks/{id}",
      security: [{ Bearer: [] }],
      request: { params: IdParamSchema },
      responses: {
        200: {
          description: "Task details",
          content: { "application/json": { schema: TaskSchema } },
        },
        400: {
          description: "Invalid task id",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Task not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");
      const cacheKey: Deno.KvKey = ["task", userId, id];

      if (kv) {
        const hit = await kv.get<Task>(cacheKey);
        if (hit.value) return c.json(hit.value, 200);
      }

      options.onTaskDbRead?.();
      const [task] = await database.pool.use((db) =>
        db.select().from(tasks).where(ownActive(id, userId))
      );
      if (!task) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      if (kv) {
        await kv.set(cacheKey, task, { expireIn: 60_000 });
      }
      return c.json(task, 200);
    },
  );

  // R4 + Bonus 2 + Bonus 13 + Bonus 16: Update task
  app.openapi(
    createRoute({
      method: "put",
      path: "/api/tasks/{id}",
      security: [{ Bearer: [] }],
      request: {
        params: IdParamSchema,
        body: {
          required: true,
          content: { "application/json": { schema: TaskBodySchema } },
        },
      },
      responses: {
        200: {
          description: "Task updated",
          content: { "application/json": { schema: TaskSchema } },
        },
        400: {
          description: "Validation failed",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Task not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");

      const [updated] = await database.pool.use((db) =>
        db
          .update(tasks)
          .set({
            title: body.title,
            description: body.description ?? null,
            status: body.status,
            priority: body.priority,
            dueDate: body.dueDate ?? null,
          })
          .where(ownActive(id, userId))
          .returning()
      );

      if (!updated) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      if (kv) await kv.delete(["task", userId, id]);
      notifyUser(userId, "updated", updated);
      return c.json(updated, 200);
    },
  );

  // R4 + Bonus 2 + Bonus 13 + Bonus 16: Soft delete task
  app.openapi(
    createRoute({
      method: "delete",
      path: "/api/tasks/{id}",
      security: [{ Bearer: [] }],
      request: { params: IdParamSchema },
      responses: {
        200: {
          description: "Task soft-deleted",
          content: { "application/json": { schema: z.object({ ok: z.boolean() }) } },
        },
        400: {
          description: "Invalid task id",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Task not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");
      const now = Math.floor(Date.now() / 1000);

      const [deleted] = await database.pool.use((db) =>
        db
          .update(tasks)
          .set({ deletedAt: now })
          .where(ownActive(id, userId))
          .returning()
      );

      if (!deleted) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      if (kv) await kv.delete(["task", userId, id]);
      notifyUser(userId, "deleted", deleted);
      return c.json({ ok: true }, 200);
    },
  );

  // Bonus 2: Restore soft-deleted task
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/tasks/{id}/restore",
      security: [{ Bearer: [] }],
      request: { params: IdParamSchema },
      responses: {
        200: {
          description: "Task restored",
          content: { "application/json": { schema: TaskSchema } },
        },
        400: {
          description: "Invalid task id",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Deleted task not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");

      const [restored] = await database.pool.use((db) =>
        db
          .update(tasks)
          .set({ deletedAt: null })
          .where(
            and(eq(tasks.id, id), eq(tasks.userId, userId), isNotNull(tasks.deletedAt)),
          )
          .returning()
      );

      if (!restored) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      if (kv) await kv.delete(["task", userId, id]);
      notifyUser(userId, "restored", restored);
      return c.json(restored, 200);
    },
  );

  // Bonus 12: Upload attachment (PNG/JPEG, <= 1 MB)
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/tasks/{id}/attachment",
      security: [{ Bearer: [] }],
      request: { params: IdParamSchema },
      responses: {
        200: {
          description: "Attachment uploaded",
          content: { "application/json": { schema: TaskSchema } },
        },
        400: {
          description: "File missing or invalid",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Task not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
        413: {
          description: "File too large (> 1 MB)",
          content: { "application/json": { schema: ErrorSchema } },
        },
        415: {
          description: "Unsupported media type",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");

      const [existing] = await database.pool.use((db) =>
        db.select().from(tasks).where(ownActive(id, userId))
      );
      if (!existing) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      const body = await c.req.parseBody();
      const file = body["file"];
      if (!(file instanceof File)) {
        return c.json({ error: "file required", requestId: c.get("requestId") }, 400);
      }
      if (file.size > 1_000_000) {
        return c.json({ error: "too large", requestId: c.get("requestId") }, 413);
      }
      if (!["image/png", "image/jpeg"].includes(file.type)) {
        return c.json({ error: "type not allowed", requestId: c.get("requestId") }, 415);
      }

      const ext = file.type === "image/png" ? "png" : "jpg";
      const filename = `${crypto.randomUUID()}.${ext}`;
      await Deno.mkdir(uploadsDir, { recursive: true });
      const bytes = new Uint8Array(await file.arrayBuffer());
      await Deno.writeFile(`${uploadsDir}/${filename}`, bytes);

      const meta: AttachmentMeta = { filename, contentType: file.type };
      const [updated] = await database.pool.use((db) =>
        db
          .update(tasks)
          .set({ attachment: JSON.stringify(meta) })
          .where(ownActive(id, userId))
          .returning()
      );

      if (kv) await kv.delete(["task", userId, id]);
      return c.json(updated, 200);
    },
  );

  // Bonus 12: Download attachment
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/tasks/{id}/attachment",
      security: [{ Bearer: [] }],
      request: { params: IdParamSchema },
      responses: {
        200: { description: "Attachment bytes" },
        400: {
          description: "Invalid task id",
          content: { "application/json": { schema: ErrorSchema } },
        },
        401: {
          description: "Unauthorized",
          content: { "application/json": { schema: ErrorSchema } },
        },
        404: {
          description: "Task or attachment not found",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const userId = c.get("userId");
      const { id } = c.req.valid("param");

      const [task] = await database.pool.use((db) =>
        db.select().from(tasks).where(ownActive(id, userId))
      );
      if (!task || !task.attachment) {
        return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
      }

      const meta = JSON.parse(task.attachment) as AttachmentMeta;
      const bytes = await Deno.readFile(`${uploadsDir}/${meta.filename}`);
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": meta.contentType },
      });
    },
  );

  // R5 + Bonus 10: Consistent error shape with requestId
  app.notFound((c) =>
    c.json({ error: "not found", requestId: c.get("requestId") }, 404)
  );
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal error", requestId: c.get("requestId") }, 500);
  });

  return app;
}
