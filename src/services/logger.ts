export type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[-_]?key|token|access[-_]?token|refresh[-_]?token|session|secret|password|passwd|upstash_redis_rest_token|t_hash_t|cf_clearance|clearkeys|license[-_]?token|credentials)$/i;

export function redactStringSecrets(value: string): string {
  return value
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/(Basic\s+)[A-Za-z0-9+/=]+/gi, "$1[REDACTED]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,})\b/g, "[REDACTED_GITHUB_TOKEN]")
    .replace(/((?:cf_clearance|t_hash_t|accountToken|__hdnea__|session|token|api_key|apikey|secret)=)([^;\s&"']+)/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|key|api_key|apikey|secret|auth|password|signature|sig)=)([^&#\s]+)/gi, "$1[REDACTED]");
}

export function redactSecrets<T>(input: T, seen = new WeakSet<object>()): T {
  if (typeof input === "string") {
    return redactStringSecrets(input) as unknown as T;
  }
  if (input === null || input === undefined || typeof input !== "object") {
    return input;
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactStringSecrets(input.message),
    } as unknown as T;
  }
  if (seen.has(input as object)) {
    return "[Circular]" as unknown as T;
  }
  seen.add(input as object);

  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item, seen)) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = redactSecrets(v, seen);
    }
  }
  return out as T;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(level: LogLevel = "info", silent = false): Logger {
  const minPriority = LOG_PRIORITY[level] ?? LOG_PRIORITY.info;

  const emit = (targetLevel: LogLevel, message: string, meta?: Record<string, unknown>) => {
    if (silent || LOG_PRIORITY[targetLevel] < minPriority) return;
    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level: targetLevel,
      service: "ChinnuApis",
      message: redactStringSecrets(message),
    };
    if (meta && Object.keys(meta).length > 0) {
      entry.meta = redactSecrets(meta);
    }
    const line = JSON.stringify(entry);
    if (targetLevel === "error") {
      console.error(line);
    } else if (targetLevel === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  };

  return {
    debug: (msg, meta) => emit("debug", msg, meta),
    info: (msg, meta) => emit("info", msg, meta),
    warn: (msg, meta) => emit("warn", msg, meta),
    error: (msg, meta) => emit("error", msg, meta),
  };
}
