import { z } from "zod";

const booleanStringSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === "boolean") return val;
    if (!val || val.trim() === "") return false;
    return ["1", "true", "yes", "on"].includes(val.trim().toLowerCase());
  });

function intEnv(defaultValue: number, min: number, max: number) {
  return z.preprocess(
    (val) => {
      if (val === undefined || val === null) return defaultValue;
      if (typeof val === "string" && val.trim() === "") return defaultValue;
      return val;
    },
    z.coerce.number().int().min(min).max(max),
  );
}

const envSchema = z.object({
  NODE_ENV: z
    .string()
    .optional()
    .transform((val): "development" | "test" | "production" => {
      const normalized = (val ?? "").trim().toLowerCase();
      if (normalized === "development" || normalized === "dev") return "development";
      if (normalized === "test") return "test";
      return "production";
    }),
  PORT: intEnv(3000, 1, 65535),
  API_AUTH_ENABLED: booleanStringSchema,
  API_KEY: z.string().optional().default(""),
  CORS_ORIGINS: z.string().optional().default(""),
  KV_BACKEND: z
    .string()
    .optional()
    .transform((v) => (v ?? "").trim().toLowerCase() || "memory")
    .pipe(z.enum(["memory", "upstash"])),
  UPSTASH_REDIS_REST_URL: z.string().optional().default(""),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(""),
  REQUEST_TIMEOUT_MS: intEnv(30000, 1000, 120000),
  PROVIDER_CONCURRENCY_LIMIT: intEnv(10, 1, 100),
  RATE_LIMIT_WINDOW_MS: intEnv(60000, 1000, 3600000),
  RATE_LIMIT_MAX_REQUESTS: intEnv(60, 1, 10000),
  CACHE_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => {
      if (typeof val === "boolean") return val;
      if (val === undefined || val.trim() === "") return true;
      return ["1", "true", "yes", "on"].includes(val.trim().toLowerCase());
    }),
  CACHE_DEFAULT_TTL_SECONDS: intEnv(300, 1, 86400),
  LOG_LEVEL: z
    .string()
    .optional()
    .transform((v) => (v ?? "").trim().toLowerCase() || "info")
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
