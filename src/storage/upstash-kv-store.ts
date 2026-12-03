import { Logger } from "../services/logger";
import {
  DEFAULT_MAX_VALUE_BYTES,
  KVHealthStatus,
  KVStore,
  ManagedKVStore,
  deserializeValue,
  normalizeKey,
  normalizeNamespace,
  serializeValue,
} from "./kv-store.interface";

const nativeFetch = globalThis.fetch.bind(globalThis);

export type UpstashFetch = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
  text(): Promise<string>;
}>;

export interface UpstashKVStoreOptions {
  restUrl: string;
  restToken: string;
  timeoutMs?: number;
  maxValueBytes?: number;
  defaultTtlSeconds?: number;
  keyPrefix?: string;
  fetchFn?: UpstashFetch;
  logger?: Logger;
}

export class UpstashKVStore implements ManagedKVStore {
  readonly backend = "upstash" as const;
  readonly persistent = true;

  private readonly restUrl: string;
  private readonly restToken: string;
  private readonly timeoutMs: number;
  private readonly maxValueBytes: number;
  private readonly defaultTtlSeconds?: number;
  private readonly keyPrefix: string;
  private readonly fetchFn: UpstashFetch;
  private readonly logger?: Logger;
  private lastError?: string;

  constructor(options: UpstashKVStoreOptions) {
    if (!options.restUrl || !options.restToken) {
      throw new Error("UpstashKVStore requires restUrl and restToken");
    }
    this.restUrl = options.restUrl.replace(/\/+$/, "");
    this.restToken = options.restToken;
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    this.defaultTtlSeconds = options.defaultTtlSeconds;
    this.keyPrefix = options.keyPrefix ?? "chinnuapis:kv";
    this.fetchFn =
      options.fetchFn ??
      ((input, init) => nativeFetch(input, init) as Promise<any>);
    this.logger = options.logger;
  }

  private fullPrefix(namespace: string): string {
    return `${this.keyPrefix}:${normalizeNamespace(namespace)}:`;
  }

  private fullKey(namespace: string, key: string): string {
    return `${this.fullPrefix(namespace)}${normalizeKey(key)}`;
  }

  private async executeCommand<T = unknown>(command: unknown[]): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchFn(this.restUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.restToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(command),
        signal: controller.signal,
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        throw new Error(`Upstash HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ""}`);
      }
      const payload = await response.json();
      if (payload?.error) {
        throw new Error(`Upstash command error: ${String(payload.error)}`);
      }
      this.lastError = undefined;
      return payload?.result as T;
    } catch (error: any) {
      const msg = error?.message || "Upstash request failed";
      this.lastError = msg;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async getNamespaced<T>(namespace: string, key: string): Promise<T | undefined> {
    try {
      const raw = await this.executeCommand<string | null>([
        "GET",
        this.fullKey(namespace, key),
      ]);
      return deserializeValue<T>(raw);
    } catch (error: any) {
      this.logger?.warn("Upstash KV get degraded; returning undefined", {
        namespace,
        error: error?.message,
      });
      return undefined;
    }
  }

  private async setNamespaced(
    namespace: string,
    key: string,
    value: unknown,
    ttlSeconds?: number,
  ): Promise<void> {
    if (value === undefined) {
      await this.deleteNamespaced(namespace, key);
      return;
    }
    const serialized = serializeValue(value, this.maxValueBytes);
    const effectiveTtl = ttlSeconds ?? this.defaultTtlSeconds;
    const cmd: unknown[] = ["SET", this.fullKey(namespace, key), serialized];
    if (effectiveTtl && effectiveTtl > 0) {
      cmd.push("EX", Math.floor(effectiveTtl));
    }
    try {
      await this.executeCommand(cmd);
    } catch (error: any) {
      this.logger?.warn("Upstash KV set degraded; continuing without persistence", {
        namespace,
        error: error?.message,
      });
    }
  }

  private async deleteNamespaced(namespace: string, key: string): Promise<boolean> {
    try {
      const deleted = await this.executeCommand<number>([
        "DEL",
        this.fullKey(namespace, key),
      ]);
      return Number(deleted) > 0;
    } catch (error: any) {
      this.logger?.warn("Upstash KV delete degraded", {
        namespace,
        error: error?.message,
      });
      return false;
    }
  }

  private async keysNamespaced(namespace: string): Promise<string[]> {
    const prefix = this.fullPrefix(namespace);
    const pattern = `${prefix}*`;
    const found: string[] = [];
    let cursor = "0";
    try {
      for (let i = 0; i < 100; i++) {
        const result = await this.executeCommand<[string, string[]]>([
          "SCAN",
          cursor,
          "MATCH",
          pattern,
          "COUNT",
          100,
        ]);
        if (!Array.isArray(result) || result.length < 2) break;
        const [nextCursor, batch] = result;
        if (Array.isArray(batch)) {
          for (const k of batch) {
            if (typeof k === "string" && k.startsWith(prefix)) {
              found.push(k.slice(prefix.length));
            }
          }
        }
        cursor = String(nextCursor);
        if (cursor === "0") break;
      }
      return Array.from(new Set(found));
    } catch (error: any) {
      this.logger?.warn("Upstash KV keys degraded; returning empty list", {
        namespace,
        error: error?.message,
      });
      return [];
    }
  }

  private async clearNamespaced(namespace: string): Promise<void> {
    const keys = await this.keysNamespaced(namespace);
    if (keys.length === 0) return;
    const fullKeys = keys.map((k) => this.fullKey(namespace, k));
    try {
      for (let i = 0; i < fullKeys.length; i += 100) {
        const chunk = fullKeys.slice(i, i + 100);
        await this.executeCommand(["DEL", ...chunk]);
      }
    } catch (error: any) {
      this.logger?.warn("Upstash KV clear degraded", {
        namespace,
        error: error?.message,
      });
    }
  }

  scope(namespace: string): KVStore {
    const ns = normalizeNamespace(namespace);
    return {
      get: <T = unknown>(key: string) => this.getNamespaced<T>(ns, key),
      set: (key: string, value: unknown, ttlSeconds?: number) =>
        this.setNamespaced(ns, key, value, ttlSeconds),
      delete: (key: string) => this.deleteNamespaced(ns, key),
      keys: () => this.keysNamespaced(ns),
      clear: () => this.clearNamespaced(ns),
    };
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.getNamespaced<T>("global", key);
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    return this.setNamespaced("global", key, value, ttlSeconds);
  }

  async delete(key: string): Promise<boolean> {
    return this.deleteNamespaced("global", key);
  }

  async keys(): Promise<string[]> {
    return this.keysNamespaced("global");
  }

  async clear(): Promise<void> {
    return this.clearNamespaced("global");
  }

  async healthCheck(): Promise<KVHealthStatus> {
    try {
      const pong = await this.executeCommand<string>(["PING"]);
      return {
        backend: "upstash",
        persistent: true,
        status: pong === "PONG" ? "ok" : "degraded",
      };
    } catch (error: any) {
      return {
        backend: "upstash",
        persistent: true,
        status: "degraded",
        error: error?.message || this.lastError || "Upstash unreachable",
      };
    }
  }
}
