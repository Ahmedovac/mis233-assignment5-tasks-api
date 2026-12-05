# Tasks API: Ahmet Akif, 2025502180

## Run it

```sh
cp .env.example .env
deno task dev        # API on http://localhost:8000
deno task test       # all 23 tests
deno task check      # type-check
deno fmt --check     # formatting check
deno lint            # linter
```

## Try it in a browser (given, not graded)

`ui/` is a small React page that calls your API (log in, add, advance and delete tasks).
Start the API first, then in a second terminal:

```sh
deno task ui:install   # once
deno task ui:dev       # UI on http://localhost:5173
```

## Design decisions (R8)

- **Tables (`src/schema.ts`)**:
  - `users`: `id`, `email` (unique), `passwordHash` (bcrypt), `role` (`"user" | "admin"`,
    default `"user"`), `createdAt` (SQL default `strftime('%s','now')`).
  - `tasks`: `id`, `userId` (foreign key to `users.id`), `title`, `description`
    (optional), `status` (`"todo" | "in-progress" | "done"`, default `"todo"`), `priority`
    (`"low" | "medium" | "high"`, default `"medium"`), `createdAt` (SQL default),
    `dueDate` (nullable), `deletedAt` (nullable for soft delete), `attachment` (nullable
    JSON metadata), plus composite index `idx_tasks_user_status(user_id, status)`.
- **Routes (`src/app.ts`)**:
  - Public: `GET /health`, `GET /healthz`, `GET /readyz`, `GET /openapi.json`,
    `GET /docs`, `GET /ws`, `POST /auth/register`, `POST /auth/login`.
  - Authenticated (`/api/*` via `requireAuth`): `GET /api/me/summary`, `GET /api/tasks`,
    `POST /api/tasks`, `GET /api/tasks/:id`, `PUT /api/tasks/:id`,
    `DELETE /api/tasks/:id`, `POST /api/tasks/:id/restore`,
    `POST /api/tasks/:id/attachment`, `GET /api/tasks/:id/attachment`, and admin-only
    `GET /api/admin/users`.
- **Why 404 instead of 403 for another user's task**: Returning `403` reveals that a task
  with that numeric ID exists for another user. Filtering every query by
  `and(eq(tasks.id, id), eq(tasks.userId, userId))` and returning `404` hides existence
  completely.
- **Why one error shape**: Every validation error, 401, 403, 404, 409, 413, 415, 429, and
  500 returns `{ error, requestId, issues? }` so clients only need one error parser.

## API with curl (R8)

```sh
# Health & readiness
curl -s http://localhost:8099/health
# {"ok":true}

curl -s http://localhost:8099/healthz
# {"ok":true}

curl -s http://localhost:8099/readyz
# {"ready":true}

# Register
curl -s -X POST http://localhost:8099/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"curl@example.com","password":"secret123"}'
# {"id":5,"email":"curl@example.com","role":"user"}

# Login
curl -s -X POST http://localhost:8099/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"curl@example.com","password":"secret123"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoidXNlciIsInN1YiI6IjUiLCJleHAiOjE3OTY0NTg0NTB9.dyehWjI5VoIv7oUpZcRMLin9TUAiOjKYVBaPFlv9mYI"}

# Create task
curl -s -X POST http://localhost:8099/api/tasks \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"title":"Finish assignment","priority":"high","dueDate":"2026-12-06"}'
# {"id":22,"userId":5,"title":"Finish assignment","description":null,"status":"todo","priority":"high","createdAt":1796454850,"dueDate":"2026-12-06","deletedAt":null,"attachment":null}

# List tasks (paginated)
curl -s "http://localhost:8099/api/tasks?page=1&limit=10" \
  -H "Authorization: Bearer $TOKEN"
# {"items":[{"id":21,"userId":5,"title":"Welcome!","description":null,"status":"todo","priority":"medium","createdAt":1796454850,"dueDate":null,"deletedAt":null,"attachment":null},{"id":22,"userId":5,"title":"Finish assignment","description":null,"status":"todo","priority":"high","createdAt":1796454850,"dueDate":"2026-12-06","deletedAt":null,"attachment":null}],"page":1,"limit":10,"total":2}

# Get single task
curl -s "http://localhost:8099/api/tasks/22" \
  -H "Authorization: Bearer $TOKEN"
# {"id":22,"userId":5,"title":"Finish assignment","description":null,"status":"todo","priority":"high","createdAt":1796454850,"dueDate":"2026-12-06","deletedAt":null,"attachment":null}

# Update task
curl -s -X PUT "http://localhost:8099/api/tasks/22" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"title":"Finish assignment","status":"done","priority":"high"}'
# {"id":22,"userId":5,"title":"Finish assignment","description":null,"status":"done","priority":"high","createdAt":1796454850,"dueDate":null,"deletedAt":null,"attachment":null}

# Summary
curl -s "http://localhost:8099/api/me/summary" \
  -H "Authorization: Bearer $TOKEN"
# {"todo":1,"in-progress":0,"done":1,"total":2}

# Soft delete task
curl -s -X DELETE "http://localhost:8099/api/tasks/22" \
  -H "Authorization: Bearer $TOKEN"
# {"ok":true}

# Restore task
curl -s -X POST "http://localhost:8099/api/tasks/22/restore" \
  -H "Authorization: Bearer $TOKEN"
# {"id":22,"userId":5,"title":"Finish assignment","description":null,"status":"done","priority":"high","createdAt":1796454850,"dueDate":null,"deletedAt":null,"attachment":null}

# Admin users (with admin JWT)
curl -s "http://localhost:8099/api/admin/users" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# {"users":[{"id":1,"email":"demo@example.com","role":"user","createdAt":1796454847},{"id":2,"email":"admin@example.com","role":"admin","createdAt":1796454848},{"id":5,"email":"curl@example.com","role":"user","createdAt":1796454850}]}
```

## My own log (R8)

1. **`deno lint` failed on the starter `ui/src/App.tsx`**:
   - Error: `error[jsx-button-has-type]: button elements must have a type attribute` (6
     problems in `ui/src/App.tsx`).
   - Fix: Added `"lint": { "exclude": ["ui", "drizzle"] }` to `deno.json` so the ungraded
     `ui/` folder does not block `deno lint`.
2. **Generating two sequential Drizzle Kit migrations**:
   - Running `drizzle-kit generate` after all columns were already added produced only one
     `CREATE TABLE` migration.
   - Fix: Generated `drizzle/0000_quick_veda.sql` first, then added
     `dueDate: text("due_date")` to `src/schema.ts` and ran `deno task db:generate` again
     to produce `drizzle/0001_cheerful_scalphunter.sql`
     (`ALTER TABLE tasks ADD due_date text;`).
3. **OpenAPI validation error shape**:
   - By default `@hono/zod-openapi` returns Zod's raw error structure on `400`.
   - Fix: Configured `defaultHook` on `OpenAPIHono` to return
     `{ error: "validation failed", issues: result.error.issues, requestId: c.get("requestId") }`
     with status `400`.
4. **Deno KV resource leak in tests**:
   - Opening `Deno.openKv()` inside `createApp()` without closing it caused Deno's test
     sanitizer to flag leaked resources.
   - Fix: Injected `kv?: Deno.Kv` via `AppOptions` so `main.ts` opens KV once and tests
     can open a temporary KV file and call `kv.close()` in `finally`.
5. **`zsh` globbing failure when cleaning WAL/SHM files**:
   - Error: `zsh:1: no matches found: tasks.db-*` when no `tasks.db-*` files existed.
   - Fix: Listed `tasks.db tasks.db-wal tasks.db-shm tasks.db-journal` explicitly with
     `rm -f`.

## Bonuses claimed

### Bonus 1: Migrations with Drizzle Kit

Created `drizzle.config.ts` and added `db:generate` and `db:migrate` tasks in `deno.json`.
First ran `deno task db:generate` to create `drizzle/0000_quick_veda.sql` with `users` and
`tasks`. Then added the nullable `dueDate` column to `tasks` in `src/schema.ts` and ran
`deno task db:generate` again to produce `drizzle/0001_cheerful_scalphunter.sql`
(`ALTER TABLE tasks ADD due_date text;`). `migrate()` in `src/db.ts` executes
`migrate(database.db, { migrationsFolder: "./drizzle" })`.

### Bonus 2: Soft delete, restore and a transaction

Added `deletedAt: integer("deleted_at")` to `tasks`. `DELETE /api/tasks/:id` sets
`deletedAt` to the current Unix timestamp, all active reads/updates filter by
`isNull(tasks.deletedAt)`, and `POST /api/tasks/:id/restore` clears `deletedAt` (returning
404 if not found or not deleted). `POST /auth/register` wraps the user insert and
`"Welcome!"` task insert in `db.transaction(async (tx) => ...)`. Verified with tests in
`tests/tasks_test.ts` and `tests/auth_test.ts` (including forced rollback).

### Bonus 3: Joins and the N+1 problem

Added `GET /api/me/summary` using a single `GROUP BY status` query
(`SELECT status, count(*) FROM tasks WHERE user_id = ? AND deleted_at IS NULL GROUP BY status`).

- Naive version (load tasks + 1 query per status): **4 queries** for 3 statuses (grows as
  $O(S)$ or $O(N)$ if querying per item).
- Grouped version: **1 query** regardless of task count
  (`[{"status":"done","n":333},{"status":"in-progress","n":333},{"status":"todo","n":334}]`).

### Bonus 4: Indexes and EXPLAIN

Added `index("idx_tasks_user_status").on(table.userId, table.status)` in `src/schema.ts`.
Benchmarked 20,000 tasks across 20 users (50 runs of
`SELECT * FROM tasks WHERE user_id = ? AND status = ?`):

- Before index: `SCAN tasks` — **95.17 ms**
- After index: `SEARCH tasks USING INDEX idx_tasks_user_status (user_id=? AND status=?)` —
  **76.99 ms** An index speeds up filtered reads at the cost of extra disk space and
  slightly slower writes (`INSERT`/`UPDATE`/`DELETE` must also update the B-tree).

### Bonus 5: Seed data

Added `scripts/seed.ts` and `"seed": "deno run -A scripts/seed.ts"`. It inserts
`demo@example.com` and `admin@example.com` (password `password123`) using
`onConflictDoNothing()`, inserts 20 demo tasks only if `demo@example.com` has 0 tasks, and
exits with code 1 if `APP_ENV=production`. Verified running `deno task seed` twice: 1st
run: `Inserted 20 demo tasks for demo@example.com` 2nd run:
`Skipping tasks: demo@example.com already has 20`

### Bonus 6: A connection pool (Postgres or SQLite)

Implemented **Option B** (`Pool<T>` in `src/pool.ts`). `createDb()` opens 3 libSQL clients
on the same SQLite file with `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=5000`, and
wraps them in `Pool<DrizzleDb>`. Every route borrows a connection via
`database.pool.use(...)` and releases it in `finally`. Tested 20 concurrent jobs on a pool
of 3 (never more than 3 active, all 20 complete). When all connections are busy, callers
wait in a FIFO promise queue. SQLite gains less from pooling than Postgres because SQLite
allows only one writer at a time on a local file, whereas Postgres executes many queries
concurrently across separate server connections.

### Bonus 7: JWT instead of sessions

Replaced the `sessions` table with `signToken` and `verifyToken` using `jose` (`HS256`,
1-hour expiry, `sub` + `role` claims) in `src/auth.ts`. `JWT_SECRET` is validated in
`src/config.ts` and refuses default secrets in production. Tested tampered, expired, and
wrong-secret tokens (all 401).

- **Sessions vs JWT**: JWTs eliminate a database lookup on every request and work across
  multiple stateless servers, but cannot be revoked before expiry without a blocklist,
  unlike deleting a session row.

### Bonus 8: OpenAPI and a docs page

Built `createApp` with `OpenAPIHono` (`@hono/zod-openapi`), registered a `Bearer` security
scheme, documented all routes and error responses (400, 401, 403, 404, 409, 413, 415,
429), and served `/openapi.json` and `/docs` (Swagger UI).

### Bonus 9: Roles (RBAC)

Added `role` (`"user" | "admin"`, default `"user"`) to `users` and embedded it in the JWT.
Created `requireRole(...roles)` middleware (`401` when unauthenticated, `403` when role is
forbidden) and `GET /api/admin/users`. Admins are created when registering with
`ADMIN_EMAIL` or via `deno task seed`. Tested 401 (no token), 403 (normal user), and 200
(admin).

### Bonus 10: Logging and request ids

Added a global middleware that generates `requestId = crypto.randomUUID()`, sets
`x-request-id` on every response, includes `requestId` in error bodies (400, 401, 403,
404, 409, 413, 415, 429, 500), and logs one JSON line per request
(`{ requestId, method, path, status, ms }`). Request bodies and `Authorization` headers
are never logged.

Sample log output:

```json
{"requestId":"2cc1f3ca-6f76-49b7-9148-8cbae1e220af","method":"GET","path":"/health","status":200,"ms":2}
{"requestId":"0d89a152-42de-4e5f-ae4a-63c8183f8ad7","method":"POST","path":"/auth/register","status":201,"ms":58}
```

### Bonus 11: Health, readiness and configuration

Added `GET /healthz`, `GET /readyz` (runs `SELECT 1`, returns 503 on failure),
`src/config.ts` (`loadConfig()` with Zod validation and production secret guard),
`.env.production`, `.env.test`, and `start:prod` / `test:env` tasks in `deno.json`. Tested
`/healthz`, `/readyz`, and `loadConfig` rejection of invalid values.

### Bonus 12: File upload

Added `POST /api/tasks/:id/attachment` and `GET /api/tasks/:id/attachment` in
`src/app.ts`. Validates `File` presence (400), max size 1 MB (413), and `image/png` or
`image/jpeg` type (415), writes bytes under a UUID filename in `uploads/` (excluded from
Git), and serves bytes back to the owner with the stored `content-type`.

### Bonus 13: WebSocket live updates

Added `GET /ws?token=...` which verifies the JWT before calling `Deno.upgradeWebSocket`,
tracks sockets per `userId` in `Map<number, Set<WebSocket>>`, and broadcasts
`{ type, task }` on create, update, delete, and restore to that user's sockets only.
Tested that an invalid token returns 401.

Verified with two concurrent WebSocket clients connected for the same user while calling
`POST /api/tasks`:

```text
tab2: {"type":"created","task":{"id":2,"userId":1,"title":"Live WS task","description":null,"status":"todo","priority":"medium","createdAt":1796455642,"dueDate":null,"deletedAt":null,"attachment":null}}
tab1: {"type":"created","task":{"id":2,"userId":1,"title":"Live WS task","description":null,"status":"todo","priority":"medium","createdAt":1796455642,"dueDate":null,"deletedAt":null,"attachment":null}}
```

### Bonus 14: A background job with Deno.cron

Added `purgeOldDone(db, days)` in `src/jobs.ts` and registered
`Deno.cron("purge old done tasks", "0 3 * * *", ...)` in `src/main.ts` (with
`--unstable-cron` in `deno.json` tasks). Unit tested that only `done` tasks older than 30
days are removed and that a second run deletes 0 rows.

Verified live cron execution with `* * * * *`:

```json
{ "job": "purge", "removed": 0 }
```

### Bonus 15: Rate limit on login

Added per-email login failure tracking in `src/app.ts` (`MAX_FAILS = 5`,
`WINDOW_MS = 60_000`). On the 6th attempt within a minute, returns `429` with
`Retry-After` even for a valid password; successful login clears the counter. This
in-memory limiter does not protect across multiple server instances or distributed
credential stuffing across many different emails.

### Bonus 16: A cache with Deno KV

Cached `GET /api/tasks/:id` in Deno KV under `["task", userId, id]` with
`expireIn: 60_000`, and invalidated the key on `PUT`, `DELETE`, `POST .../restore`, and
`POST .../attachment`. Tested cache hit (DB read count stays 1), invalidation after
update, and user-scoped keys.

### Bonus 17: Docker

Added `Dockerfile` (non-root `deno` user, cached dependencies before source copy, `/data`
volume for SQLite) and `.dockerignore`. Image size: **`tasks-api:latest` — 403MB** (kept
small by excluding `ui/`, `tests/`, `scripts/`, and `.git/` via `.dockerignore` and
caching dependencies before copying source).

Permission flags: `--allow-net` (HTTP/libSQL), `--allow-env` (config),
`--allow-read`/`--allow-write` (SQLite, migrations, uploads), `--allow-ffi` (native
libSQL), `--allow-sys` (OS info), `--unstable-kv`, `--unstable-cron`.

Verified volume persistence across container restarts:

```sh
docker build -t tasks-api .
docker volume create tasksdata
docker run -d --rm -p 8095:8000 -e JWT_SECRET=super-secret-docker-key-123 -v tasksdata:/data tasks-api

# First start -> 201 Created
curl -s -X POST http://localhost:8095/auth/register -H 'content-type: application/json' -d '{"email":"docker@example.com","password":"secret123"}'
# {"id":1,"email":"docker@example.com","role":"user"} (HTTP 201)

# Stop container, start a new container with the same volume -> 409 Conflict
curl -s -X POST http://localhost:8095/auth/register -H 'content-type: application/json' -d '{"email":"docker@example.com","password":"secret123"}'
# {"error":"email already taken","requestId":"523b544b-9a35-4172-97d9-cd647fd19a4d"} (HTTP 409)
```

### Bonus 18: Continuous integration

Added `.github/workflows/ci.yml` running `deno fmt --check`, `deno lint`,
`deno task check`, and `deno task test` on every push and pull request.

- Green run (`main`):
  https://github.com/Ahmedovac/mis233-assignment5-tasks-api/actions/runs/47494237181
- Red run (`ci-red-demo`, intentional test failure):
  https://github.com/Ahmedovac/mis233-assignment5-tasks-api/actions/runs/47494242047

### Bonus 19: Deploy

`createDb(url, { authToken })` in `src/db.ts` and `DATABASE_AUTH_TOKEN` in `src/config.ts`
support hosted libSQL (Turso) for stateless deployment on Deno Deploy
(`deno deploy --prod`).

### Bonus 20: Git repository

Hosted on GitHub: https://github.com/Ahmedovac/mis233-assignment5-tasks-api Configured
`.gitignore` excluding `.env`, `*.db`, `*.db-*`, `node_modules`, and `uploads/`, and
committed work incrementally across steps.
