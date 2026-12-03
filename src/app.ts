import express, { Express } from "express";
import path from "path";
import swaggerUi from "swagger-ui-express";
import { createGeneralRoutes } from "./api/routes/general.routes";
import { createProvidersRoutes } from "./api/routes/providers.routes";
import { AppConfig, loadConfig } from "./config/env";
import { installSafeGlobalFetch } from "./core/provider-context";
import { ProviderExecutor } from "./core/provider-executor";
import { ProviderRegistry } from "./core/provider-registry";
import { buildOpenApiSpec } from "./docs/openapi";
import { createApiAuthMiddleware } from "./middleware/auth";
import { createCorsMiddleware } from "./middleware/cors";
import { createErrorHandler } from "./middleware/error-handler";
import { createRateLimitMiddleware } from "./middleware/rate-limit";
import { requestIdMiddleware } from "./middleware/request-id";
import { securityHeadersMiddleware } from "./middleware/security-headers";
import { Logger, createLogger } from "./services/logger";
import { DnsLookupFn } from "./services/ssrf-guard";
import { BoundedTTLCache } from "./services/ttl-cache";
import { createKVStore } from "./storage/create-kv-store";
import { ManagedKVStore } from "./storage/kv-store.interface";

export interface AppDependencies {
  rootDir?: string;
  version?: string;
  config?: AppConfig;
  logger?: Logger;
  kvStore?: ManagedKVStore;
  cache?: BoundedTTLCache;
  registry?: ProviderRegistry;
  executor?: ProviderExecutor;
  checkDns?: boolean;
  dnsLookup?: DnsLookupFn;
  axiosTransport?: any;
}

export interface AppContainer {
  app: Express;
  config: AppConfig;
  logger: Logger;
  kvStore: ManagedKVStore;
  cache: BoundedTTLCache;
  registry: ProviderRegistry;
  executor: ProviderExecutor;
}

export function createApp(deps: AppDependencies = {}): AppContainer {
  const rootDir = deps.rootDir ?? process.cwd();
  const version = deps.version ?? "1.0.0";
  const config = deps.config ?? loadConfig();
  const logger = deps.logger ?? createLogger(config.logLevel);
  const kvStore = deps.kvStore ?? createKVStore(config, { logger });
  const cache =
    deps.cache ??
    new BoundedTTLCache({
      enabled: config.cacheEnabled,
      defaultTtlSeconds: config.cacheDefaultTtlSeconds,
    });

  installSafeGlobalFetch({
    timeoutMs: config.requestTimeoutMs,
    urlsJsonPath: path.join(rootDir, "urls.json"),
    checkDns: deps.checkDns,
    dnsLookup: deps.dnsLookup,
  });

  const registry = deps.registry ?? new ProviderRegistry(rootDir);
  const executor =
    deps.executor ??
    new ProviderExecutor({
      registry,
      kvStore,
      cache,
      timeoutMs: config.requestTimeoutMs,
      concurrencyLimit: config.providerConcurrencyLimit,
      urlsJsonPath: path.join(rootDir, "urls.json"),
      checkDns: deps.checkDns,
      dnsLookup: deps.dnsLookup,
      axiosTransport: deps.axiosTransport,
      logger,
    });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(requestIdMiddleware);
  app.use(securityHeadersMiddleware);
  app.use(createCorsMiddleware(config.corsOrigins));
  app.use(express.json({ limit: "64kb" }));
  app.use(express.urlencoded({ extended: false, limit: "64kb" }));
  app.use(
    createRateLimitMiddleware({
      windowMs: config.rateLimitWindowMs,
      maxRequests: config.rateLimitMaxRequests,
    }),
  );
  app.use(createApiAuthMiddleware(config.apiAuthEnabled, config.apiKey));

  const openApiSpec = buildOpenApiSpec(version);
  app.get("/openapi.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use(
    "/docs",
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec, {
      customSiteTitle: "ChinnuApis Developer Documentation",
    }),
  );

  app.use(
    "/",
    createGeneralRoutes({
      version,
      registry,
      kvStore,
      cache,
      executor,
    }),
  );

  app.use(
    "/api/v1",
    createProvidersRoutes({
      registry,
      executor,
      cache,
    }),
  );

  app.use((req, res) => {
    res.status(404).json({
      success: false,
      service: "ChinnuApis",
      error: {
        code: "NOT_FOUND",
        message: `Route '${req.method} ${req.path}' was not found`,
        statusCode: 404,
      },
      requestId: req.requestId || "unknown",
      timestamp: new Date().toISOString(),
    });
  });

  app.use(createErrorHandler(logger));

  return {
    app,
    config,
    logger,
    kvStore,
    cache,
    registry,
    executor,
  };
}
