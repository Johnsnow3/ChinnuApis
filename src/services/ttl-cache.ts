interface CacheRecord<T> {
  value: T;
  expiresAt: number;
}

export interface TTLCacheOptions {
  enabled?: boolean;
  maxEntries?: number;
  defaultTtlSeconds?: number;
}

export class BoundedTTLCache {
  private readonly store = new Map<string, CacheRecord<unknown>>();
  private readonly enabled: boolean;
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private hits = 0;
  private misses = 0;

  constructor(options: TTLCacheOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.maxEntries = options.maxEntries ?? 1000;
    this.defaultTtlMs = (options.defaultTtlSeconds ?? 300) * 1000;
  }

  get<T>(key: string): T | undefined {
    if (!this.enabled) return undefined;
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      this.misses++;
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSeconds?: number): void {
    if (!this.enabled || value === undefined) return;
    const ttlMs = (ttlSeconds !== undefined ? ttlSeconds * 1000 : this.defaultTtlMs);
    if (ttlMs <= 0) return;

    if (!this.store.has(key) && this.store.size >= this.maxEntries) {
      this.pruneExpired();
    }
    while (!this.store.has(key) && this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }

    this.store.delete(key);
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  pruneExpired(): number {
    const now = Date.now();
    let pruned = 0;
    for (const [key, entry] of this.store.entries()) {
      if (now >= entry.expiresAt) {
        this.store.delete(key);
        pruned++;
      }
    }
    return pruned;
  }

  stats() {
    this.pruneExpired();
    return {
      enabled: this.enabled,
      entries: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
    };
  }
}

export const CACHE_TTLS = {
  PROVIDER_REGISTRY: 300,
  CATALOG: 180,
  GENRES: 300,
  POSTS: 120,
  SEARCH: 90,
  META: 600,
  EPISODES: 180,
  PROVIDER_STATUS: 60,
} as const;
