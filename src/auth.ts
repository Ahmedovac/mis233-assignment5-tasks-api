// Ahmet Akif, 2025502180
import bcrypt from "bcryptjs";
import type { MiddlewareHandler } from "hono";
import { jwtVerify, SignJWT } from "jose";

export type Role = "user" | "admin";

export type AppEnv = {
  Variables: {
    userId: number;
    role: Role;
    requestId: string;
  };
};

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

function getSecretBytes(secretOverride?: string): Uint8Array {
  const secret = secretOverride ?? Deno.env.get("JWT_SECRET") ?? "dev-secret";
  return new TextEncoder().encode(secret);
}

/** Sign a 1-hour HS256 JWT containing the user's id (sub) and role. */
export function signToken(
  userId: number,
  role: Role = "user",
  secretOverride?: string,
  expiresIn = "1h",
): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setExpirationTime(expiresIn)
    .sign(getSecretBytes(secretOverride));
}

export interface TokenPayload {
  userId: number;
  role: Role;
}

/** Verify a JWT and return `{ userId, role }`, or `null` if invalid or expired. */
export async function verifyToken(
  token: string,
  secretOverride?: string,
): Promise<TokenPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecretBytes(secretOverride));
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;
    const role: Role = payload.role === "admin" ? "admin" : "user";
    return { userId, role };
  } catch {
    return null;
  }
}

/** Extract Bearer token from Authorization header and attach userId + role to context. */
export const requireAuth =
  (secretOverride?: string): MiddlewareHandler<AppEnv> => async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const verified = await verifyToken(token, secretOverride);
    if (verified === null) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    c.set("userId", verified.userId);
    c.set("role", verified.role);
    await next();
  };

/** Require the authenticated user to have one of the allowed roles (401 or 403). */
export const requireRole =
  (...roles: Role[]): MiddlewareHandler<AppEnv> => async (c, next) => {
    const role = c.get("role");
    if (!role) {
      return c.json({ error: "unauthenticated", requestId: c.get("requestId") }, 401);
    }
    if (!roles.includes(role)) {
      return c.json({ error: "forbidden", requestId: c.get("requestId") }, 403);
    }
    await next();
  };
