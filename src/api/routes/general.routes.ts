import { Router } from "express";
import { ProviderExecutor } from "../../core/provider-executor";
import { ProviderRegistry } from "../../core/provider-registry";
import { BoundedTTLCache } from "../../services/ttl-cache";
import { ManagedKVStore } from "../../storage/kv-store.interface";
import { asyncHandler } from "../async-handler";

export interface GeneralRoutesDeps {
  version: string;
  registry: ProviderRegistry;
  kvStore: ManagedKVStore;
  cache: BoundedTTLCache;
  executor: ProviderExecutor;
}

export function createGeneralRoutes(deps: GeneralRoutesDeps): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({
      name: "ChinnuApis",
      tagline: "Powering Your Cinema. Your Universe.",
      description: "A unified content-provider API platform.",
      version: deps.version,
      status: "online",
      documentation: "/docs",
      openapi: "/openapi.json",
      health: "/health",
      api: "/api/v1",
    });
  });

  router.get(
    "/health",
    asyncHandler(async (_req, res) => {
      const kvHealth = await deps.kvStore.healthCheck();
      const mem = process.memoryUsage();
      const mb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(2));

      res.json({
        status: kvHealth.status === "ok" ? "ok" : "degraded",
        service: "ChinnuApis",
        tagline: "Powering Your Cinema. Your Universe.",
        version: deps.version,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        memory: {
          rssMb: mb(mem.rss),
          heapUsedMb: mb(mem.heapUsed),
          heapTotalMb: mb(mem.heapTotal),
        },
        kvStore: {
          backend: kvHealth.backend,
          persistent: kvHealth.persistent,
          status: kvHealth.status,
          ...(kvHealth.error ? { error: kvHealth.error } : {}),
        },
        providers: deps.registry.counts(),
        cache: deps.cache.stats(),
        inFlightExecutions: deps.executor.inFlightCount,
      });
    }),
  );

  router.get("/api/v1", (_req, res) => {
    res.json({
      name: "ChinnuApis",
      tagline: "Powering Your Cinema. Your Universe.",
      description: "A unified content-provider API platform.",
      version: deps.version,
      apiVersion: "v1",
      attribution:
        "Provider modules sourced from Zenda-Cross/vega-providers (preserved with original licenses and notices).",
      documentation: "/docs",
      endpoints: [
        "GET /api/v1/providers",
        "GET /api/v1/providers/:provider",
        "GET /api/v1/providers/:provider/status",
        "GET /api/v1/providers/:provider/catalog",
        "GET /api/v1/providers/:provider/genres",
        "GET /api/v1/providers/:provider/posts?filter=&page=1",
        "GET /api/v1/providers/:provider/search?q=&page=1",
        "GET /api/v1/providers/:provider/meta?link=",
        "GET /api/v1/providers/:provider/episodes?url=",
        "GET /api/v1/providers/:provider/stream?link=&type=movie&download=false",
      ],
    });
  });

  return router;
}
