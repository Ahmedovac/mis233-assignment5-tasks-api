// Ahmet Akif, STUDENT_NUMBER
import { assertEquals, assertExists } from "@std/assert";
import { eq } from "drizzle-orm";
import { signToken } from "../src/auth.ts";
import { users } from "../src/schema.ts";
import { freshApp, freshCtx, registerAndLogin } from "./helpers.ts";

Deno.test("register creates user (201) without passwordHash and duplicate email is 409", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    const res1 = await app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "secret123" }),
    });
    assertEquals(res1.status, 201);
    const body1 = await res1.json();
    assertEquals(body1.email, "a@example.com");
    assertEquals(body1.passwordHash, undefined);

    const res2 = await app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "secret123" }),
    });
    assertEquals(res2.status, 409);
    const body2 = await res2.json();
    assertExists(body2.error);
  } finally {
    await cleanup();
  }
});

Deno.test("register with bad body returns 400 validation failed", async () => {
  const app = await freshApp();
  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email", password: "123" }),
  });
  assertEquals(res.status, 400);
  const body = await res.json();
  assertEquals(body.error, "validation failed");
  assertExists(body.issues);
});

Deno.test("register transaction rolls back user if welcome task insert throws", async () => {
  const { app, db, cleanup } = await freshCtx({
    onWelcomeTaskHook: () => {
      throw new Error("simulated welcome task failure");
    },
  });
  try {
    const res = await app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rollback@example.com", password: "secret123" }),
    });
    assertEquals(res.status, 500);
    const found = await db.db
      .select()
      .from(users)
      .where(eq(users.email, "rollback@example.com"));
    assertEquals(found.length, 0);
  } finally {
    await cleanup();
  }
});

Deno.test("login with right password returns token (200) and wrong password is 401", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    await app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "secret123" }),
    });

    const bad = await app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "wrongpassword" }),
    });
    assertEquals(bad.status, 401);
    const badBody = await bad.json();
    assertEquals(badBody.error, "invalid email or password");

    const good = await app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", password: "secret123" }),
    });
    assertEquals(good.status, 200);
    const goodBody = await good.json();
    assertExists(goodBody.token);
  } finally {
    await cleanup();
  }
});

Deno.test("JWT: tampered, expired, and wrong-secret tokens all return 401", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "jwt@example.com");

  // Tampered token (flip last character)
  const tampered = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
  const r1 = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${tampered}` },
  });
  assertEquals(r1.status, 401);

  // Expired token
  const expired = await signToken(1, "user", undefined, "-1s");
  const r2 = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${expired}` },
  });
  assertEquals(r2.status, 401);

  // Token signed with another secret
  const otherSecret = await signToken(1, "user", "completely-different-secret");
  const r3 = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${otherSecret}` },
  });
  assertEquals(r3.status, 401);
});

Deno.test("Rate limit: 5 failed logins trigger 429 with Retry-After even with right password", async () => {
  const { app, cleanup } = await freshCtx();
  try {
    await app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rate@example.com", password: "secret123" }),
    });

    for (let i = 0; i < 5; i++) {
      const res = await app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "rate@example.com", password: "wrongpass" }),
      });
      assertEquals(res.status, 401);
    }

    const sixth = await app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rate@example.com", password: "secret123" }),
    });
    assertEquals(sixth.status, 429);
    assertExists(sixth.headers.get("Retry-After"));
  } finally {
    await cleanup();
  }
});

Deno.test("RBAC: /api/admin/users returns 401 without token, 403 for user, 200 for admin", async () => {
  const { app, cleanup } = await freshCtx({ adminEmail: "admin@example.com" });
  try {
    const noToken = await app.request("/api/admin/users");
    assertEquals(noToken.status, 401);

    const userToken = await registerAndLogin(app, "normal@example.com");
    const forbidden = await app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${userToken}` },
    });
    assertEquals(forbidden.status, 403);

    const adminToken = await registerAndLogin(app, "admin@example.com");
    const allowed = await app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assertEquals(allowed.status, 200);
    const body = await allowed.json();
    assertEquals(body.users.length, 2);
  } finally {
    await cleanup();
  }
});
