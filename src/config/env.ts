import { z } from "zod";

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === "boolean") return val;
    if (!val) return false;
    return ["1", "true", "yes", "on"].includes(val.trim().toLowerCase());
  });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_AUTH_ENABLED: booleanStringSchema,
  API_KEY: z.string().optional().default(""),
  CORS_ORIGINS: z.string().optional().default(""),
  KV_BACKEND: z
    .string()
    .optional()
    .transform((v) => (v || "memory").trim().toLowerCase())
    .pipe(z.enum(["memory", "upstash"])),
  UPSTASH_REDIS_REST_URL: z.string().optional().default(""),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(""),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  PROVIDER_CONCURRENCY_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(10000).default(60),
  CACHE_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => {
      if (typeof val === "boolean") return val;
      if (val === undefined || val === "") return true;
      return ["1", "true", "yes", "on"].includes(val.trim().toLowerCase());
    }),
  CACHE_DEFAULT_TTL_SECONDS: z.coerce.number().int().min(1).max(86400).default(300),
  LOG_LEVEL: z
    .string()
    .optional()
    .transform((v) => (v || "info").trim().toLowerCase())
    .pipe(z.enum(["debug", "info", "warn", "error"])),
});

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  apiAuthEnabled: boolean;
  apiKey: string;
  corsOrigins: string[];
  kvBackend: "memory" | "upstash";
  upstashRedisRestUrl: string;
  upstashRedisRestToken: string;
  requestTimeoutMs: number;
  providerConcurrencyLimit: number;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  cacheEnabled: boolean;
  cacheDefaultTtlSeconds: number;
  logLevel: "debug" | "info" | "warn" | "error";
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.parse(env);

  if (parsed.API_AUTH_ENABLED && parsed.API_KEY.trim().length === 0) {
    throw new Error("Configuration error: API_KEY is required when API_AUTH_ENABLED=true");
  }

  if (parsed.KV_BACKEND === "upstash") {
    const url = parsed.UPSTASH_REDIS_REST_URL.trim();
    const token = parsed.UPSTASH_REDIS_REST_TOKEN.trim();
    if (!url || !token) {
      throw new Error(
        "Configuration error: UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are both required when KV_BACKEND=upstash",
      );
    }
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error("Configuration error: UPSTASH_REDIS_REST_URL must be a valid URL");
    }
    if (!["https:", "http:"].includes(parsedUrl.protocol)) {
      throw new Error("Configuration error: UPSTASH_REDIS_REST_URL must use http or https");
    }
  }

  const corsOrigins = parsed.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    apiAuthEnabled: parsed.API_AUTH_ENABLED,
    apiKey: parsed.API_KEY.trim(),
    corsOrigins,
    kvBackend: parsed.KV_BACKEND,
    upstashRedisRestUrl: parsed.UPSTASH_REDIS_REST_URL.trim().replace(/\/+$/, ""),
    upstashRedisRestToken: parsed.UPSTASH_REDIS_REST_TOKEN.trim(),
    requestTimeoutMs: parsed.REQUEST_TIMEOUT_MS,
    providerConcurrencyLimit: parsed.PROVIDER_CONCURRENCY_LIMIT,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: parsed.RATE_LIMIT_MAX_REQUESTS,
    cacheEnabled: parsed.CACHE_ENABLED,
    cacheDefaultTtlSeconds: parsed.CACHE_DEFAULT_TTL_SECONDS,
    logLevel: parsed.LOG_LEVEL,
  };
}
