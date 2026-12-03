export interface KVStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<boolean>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface KVHealthStatus {
  backend: "memory" | "upstash";
  persistent: boolean;
  status: "ok" | "degraded";
  error?: string;
}

export interface ManagedKVStore extends KVStore {
  readonly backend: "memory" | "upstash";
  readonly persistent: boolean;
  scope(namespace: string): KVStore;
  healthCheck(): Promise<KVHealthStatus>;
}

export function normalizeNamespace(namespace: string): string {
  const cleaned = String(namespace || "default")
    .trim()
    .replace(/[^A-Za-z0-9_.-]/g, "_");
  return cleaned || "default";
}

export function normalizeKey(key: string): string {
  if (typeof key !== "string" || key.length === 0) {
    throw new Error("KVStore key must be a non-empty string");
  }
  return key;
}

export const DEFAULT_MAX_VALUE_BYTES = 512 * 1024; // 512 KB cap — never store media files in KV

export function serializeValue(value: unknown, maxBytes = DEFAULT_MAX_VALUE_BYTES): string {
  if (value === undefined) {
    throw new Error("KVStore cannot store undefined value");
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("KVStore value is not JSON serializable");
  }
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw new Error(`KVStore value exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  return serialized;
}

export function deserializeValue<T>(raw: unknown): T | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw !== "string") {
    return raw as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
