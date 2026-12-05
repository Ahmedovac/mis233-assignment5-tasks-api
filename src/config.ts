// Ahmet Akif, 2025502180
import { z } from "zod";

const ConfigSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  DATABASE_URL: z.string().min(1).default("file:./tasks.db"),
  DATABASE_AUTH_TOKEN: z.string().optional(),
  JWT_SECRET: z.string().min(1).default("dev-secret"),
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  ADMIN_EMAIL: z.email().optional(),
});

export type AppConfig = z.infer<typeof ConfigSchema>;

const INSECURE_SECRETS = new Set([
  "dev-secret",
  "change-me",
  "replace-with-strong-secret",
]);

/**
 * Parse and validate environment configuration once.
 * Throws a clear error if any variable is invalid or if production uses an insecure secret.
 */
export function loadConfig(
  rawEnv: Record<string, string | undefined> = Deno.env.toObject(),
): AppConfig {
  const normalized: Record<string, string | undefined> = { ...rawEnv };
  if (normalized.ADMIN_EMAIL === "") delete normalized.ADMIN_EMAIL;
  if (normalized.DATABASE_AUTH_TOKEN === "") delete normalized.DATABASE_AUTH_TOKEN;

  const parsed = ConfigSchema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }

  if (
    parsed.data.APP_ENV === "production" &&
    (INSECURE_SECRETS.has(parsed.data.JWT_SECRET) || parsed.data.JWT_SECRET.length < 16)
  ) {
    throw new Error(
      "Invalid configuration: JWT_SECRET must be a strong secret (>= 16 chars) in production",
    );
  }

  return parsed.data;
}
