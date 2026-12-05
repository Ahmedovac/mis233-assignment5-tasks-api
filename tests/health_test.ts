// Ahmet Akif, 2025502180
import { assert, assertEquals, assertExists, assertThrows } from "@std/assert";
import { loadConfig } from "../src/config.ts";
import { freshApp, freshCtx } from "./helpers.ts";

Deno.test("GET /health answers 200 and { ok: true }", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const res = await app.request("/health");
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { ok: true });
    assertExists(res.headers.get("x-request-id"));
  } finally {
    await cleanup();
  }
});

Deno.test("GET /healthz and /readyz answer 200 when DB is up", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const h = await app.request("/healthz");
    assertEquals(h.status, 200);
    assertEquals(await h.json(), { ok: true });

    const r = await app.request("/readyz");
    assertEquals(r.status, 200);
    assertEquals(await r.json(), { ready: true });
  } finally {
    await cleanup();
  }
});

Deno.test("404 response includes requestId and consistent error shape", async () => {
  const app = await freshApp();
  const res = await app.request("/unknown-route");
  assertEquals(res.status, 404);
  const reqId = res.headers.get("x-request-id");
  assertExists(reqId);
  const body = await res.json();
  assertEquals(body.error, "not found");
  assertEquals(body.requestId, reqId);
});

Deno.test("GET /openapi.json and /docs serve OpenAPI spec and Swagger UI", async () => {
  const app = await freshApp();
  const specRes = await app.request("/openapi.json");
  assertEquals(specRes.status, 200);
  const spec = await specRes.json();
  assert(spec.paths["/auth/register"]);
  assert(spec.paths["/api/tasks"]);
  assert(spec.components?.securitySchemes?.Bearer);

  const docsRes = await app.request("/docs");
  assertEquals(docsRes.status, 200);
  const html = await docsRes.text();
  assert(html.includes("/openapi.json"));
});

Deno.test("loadConfig rejects invalid PORT and insecure production secret", () => {
  assertThrows(() => loadConfig({ PORT: "not-a-number" }));
  assertThrows(() => loadConfig({ APP_ENV: "production", JWT_SECRET: "dev-secret" }));
  const ok = loadConfig({
    APP_ENV: "production",
    JWT_SECRET: "a-very-long-and-secure-secret-key",
    PORT: "9000",
  });
  assertEquals(ok.PORT, 9000);
});

Deno.test("intentional failure for CI red run demo", () => {
  if (1 === 1) throw new Error("intentional CI failure");
});
