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

interface MemoryEntry {
  serialized: string;
  expiresAt?: number;
}

export interface MemoryKVStoreOptions {
  maxEntries?: number;
  maxValueBytes?: number;
  defaultTtlSeconds?: number;
  keyPrefix?: string;
}

export class MemoryKVStore implements ManagedKVStore {
  readonly backend = "memory" as const;
  readonly persistent = false;

  private readonly entries = new Map<string, MemoryEntry>();
  private readonly maxEntries: number;
  private readonly maxValueBytes: number;
  private readonly defaultTtlSeconds?: number;
  private readonly keyPrefix: string;

  constructor(options: MemoryKVStoreOptions = {}) {
    this.maxEntries = options.maxEntries ?? 5000;
    this.maxValueBytes = options.maxValueBytes ?? DEFAULT_MAX_VALUE_BYTES;
    this.defaultTtlSeconds = options.defaultTtlSeconds;
    this.keyPrefix = options.keyPrefix ?? "chinnuapis:kv";
  }

  private fullPrefix(namespace: string): string {
    return `${this.keyPrefix}:${normalizeNamespace(namespace)}:`;
  }

  private fullKey(namespace: string, key: string): string {
    return `${this.fullPrefix(namespace)}${normalizeKey(key)}`;
  }

  private isExpired(entry: MemoryEntry): boolean {
    return entry.expiresAt !== undefined && Date.now() >= entry.expiresAt;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.entries.entries()) {
      if (v.expiresAt !== undefined && now >= v.expiresAt) {
        this.entries.delete(k);
      }
    }
  }

  private evictIfNeeded(targetKey: string): void {
    if (this.entries.has(targetKey)) return;
    if (this.entries.size >= this.maxEntries) {
      this.pruneExpired();
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  private async getNamespaced<T>(namespace: string, key: string): Promise<T | undefined> {
    const composite = this.fullKey(namespace, key);
    const entry = this.entries.get(composite);
    if (!entry) return undefined;
    if (this.isExpired(entry)) {
      this.entries.delete(composite);
      return undefined;
    }
    // Refresh insertion order for basic LRU eviction.
    this.entries.delete(composite);
    this.entries.set(composite, entry);
    return deserializeValue<T>(entry.serialized);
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
    const composite = this.fullKey(namespace, key);
    const serialized = serializeValue(value, this.maxValueBytes);
    const effectiveTtl = ttlSeconds ?? this.defaultTtlSeconds;
    const expiresAt =
      effectiveTtl && effectiveTtl > 0 ? Date.now() + effectiveTtl * 1000 : undefined;

    this.evictIfNeeded(composite);
    this.entries.delete(composite);
    this.entries.set(composite, { serialized, expiresAt });
  }

  private async deleteNamespaced(namespace: string, key: string): Promise<boolean> {
    return this.entries.delete(this.fullKey(namespace, key));
  }

  private async keysNamespaced(namespace: string): Promise<string[]> {
    this.pruneExpired();
    const prefix = this.fullPrefix(namespace);
    const result: string[] = [];
    for (const k of this.entries.keys()) {
      if (k.startsWith(prefix)) {
        result.push(k.slice(prefix.length));
      }
    }
    return result;
  }

  private async clearNamespaced(namespace: string): Promise<void> {
    const prefix = this.fullPrefix(namespace);
    for (const k of Array.from(this.entries.keys())) {
      if (k.startsWith(prefix)) {
        this.entries.delete(k);
      }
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
    return {
      backend: "memory",
      persistent: false,
      status: "ok",
    };
  }
}
