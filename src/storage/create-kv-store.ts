import { AppConfig } from "../config/env";
import { Logger } from "../services/logger";
import { ManagedKVStore } from "./kv-store.interface";
import { MemoryKVStore } from "./memory-kv-store";
import { UpstashFetch, UpstashKVStore } from "./upstash-kv-store";

export interface CreateKVStoreOptions {
  fetchFn?: UpstashFetch;
  logger?: Logger;
}

export function createKVStore(
  config: Pick<
    AppConfig,
    "kvBackend" | "upstashRedisRestUrl" | "upstashRedisRestToken"
  >,
  options: CreateKVStoreOptions = {},
): ManagedKVStore {
  if (config.kvBackend === "upstash") {
    if (!config.upstashRedisRestUrl || !config.upstashRedisRestToken) {
      throw new Error(
        "KV_BACKEND=upstash requires both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN",
      );
    }
    options.logger?.info("Configured Upstash Redis REST KV backend", {
      persistent: true,
    });
    return new UpstashKVStore({
      restUrl: config.upstashRedisRestUrl,
      restToken: config.upstashRedisRestToken,
      fetchFn: options.fetchFn,
      logger: options.logger,
    });
  }

  options.logger?.warn(
    "Upstash is not configured (KV_BACKEND=memory). Using in-memory KV storage; provider settings and session data will be lost when the process restarts.",
  );
  return new MemoryKVStore();
}
