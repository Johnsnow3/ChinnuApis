import { Router } from "express";
import { z } from "zod";
import { ProviderExecutor } from "../../core/provider-executor";
import { ProviderCapabilities } from "../../core/provider-loader";
import { ProviderRegistry } from "../../core/provider-registry";
import { validateProviderInputLink } from "../../services/ssrf-guard";
import { BoundedTTLCache, CACHE_TTLS } from "../../services/ttl-cache";
import { asyncHandler } from "../async-handler";

const providerParamSchema = z.object({
  provider: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.-]+$/, "Invalid provider identifier"),
});

const optionalBooleanQuery = z
  .enum(["true", "false"])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === "true"));

const listProvidersQuerySchema = z.object({
  enabled: optionalBooleanQuery,
  category: z.string().trim().min(1).max(32).optional(),
  includeAdult: optionalBooleanQuery,
  capability: z
    .enum([
      "catalog",
      "genres",
      "posts",
      "search",
      "meta",
      "episodes",
      "stream",
      "settings",
    ])
    .optional(),
});

const postsQuerySchema = z.object({
  filter: z.string().max(512).optional().default(""),
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
});

const searchQuerySchema = z.object({
  q: z.string().trim().min(1, "Search query 'q' is required").max(256),
  page: z.coerce.number().int().min(1).max(1000).optional().default(1),
});

const metaQuerySchema = z.object({
  link: z.string().trim().min(1, "Query parameter 'link' is required").max(2048),
});

const episodesQuerySchema = z.object({
  url: z.string().trim().min(1, "Query parameter 'url' is required").max(2048),
});

const streamQuerySchema = z.object({
  link: z.string().trim().min(1, "Query parameter 'link' is required").max(2048),
  type: z.string().trim().min(1).max(32).optional().default("movie"),
  download: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

function formatEnvelope(
  provider: { id: string; name: string; version: string },
  data: unknown,
  cached: boolean,
) {
  return {
    success: true,
    service: "ChinnuApis",
    provider: {
      id: provider.id,
      name: provider.name,
      version: provider.version,
    },
    cached,
    timestamp: new Date().toISOString(),
    data,
  };
}

export interface ProvidersRoutesDeps {
  registry: ProviderRegistry;
  executor: ProviderExecutor;
  cache: BoundedTTLCache;
}

export function createProvidersRoutes(deps: ProvidersRoutesDeps): Router {
  const router = Router();

  router.get("/providers", (req, res) => {
    const query = listProvidersQuerySchema.parse(req.query);
    const cacheKey = `registry:list:${JSON.stringify(query)}`;
    const cached = deps.cache.get<unknown[]>(cacheKey);
    if (cached) {
      res.json({
        success: true,
        service: "ChinnuApis",
        cached: true,
        count: cached.length,
        timestamp: new Date().toISOString(),
        providers: cached,
      });
      return;
    }

    const providers = deps.registry.list({
      enabled: query.enabled,
      category: query.category,
      includeAdult: query.includeAdult,
      capability: query.capability as keyof ProviderCapabilities | undefined,
    });
    deps.cache.set(cacheKey, providers, CACHE_TTLS.PROVIDER_REGISTRY);

    res.json({
      success: true,
      service: "ChinnuApis",
      cached: false,
      count: providers.length,
      timestamp: new Date().toISOString(),
      providers,
    });
  });

  router.get("/providers/:provider", (req, res) => {
    const { provider } = providerParamSchema.parse(req.params);
    const details = deps.registry.getDetails(provider);
    res.json({
      success: true,
      service: "ChinnuApis",
      timestamp: new Date().toISOString(),
      provider: details,
    });
  });

  router.get("/providers/:provider/status", (req, res) => {
    const { provider } = providerParamSchema.parse(req.params);
    const status = deps.registry.getStatus(provider);
    res.json({
      success: true,
      service: "ChinnuApis",
      timestamp: new Date().toISOString(),
      status,
    });
  });

  router.get(
    "/providers/:provider/catalog",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const result = await deps.executor.getCatalog(provider);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/genres",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const result = await deps.executor.getGenres(provider);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/posts",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const { filter, page } = postsQuerySchema.parse(req.query);
      const result = await deps.executor.getPosts(provider, filter, page);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/search",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const { q, page } = searchQuerySchema.parse(req.query);
      const result = await deps.executor.getSearchPosts(provider, q, page);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/meta",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const { link } = metaQuerySchema.parse(req.query);
      const safeLink = validateProviderInputLink(link);
      const result = await deps.executor.getMeta(provider, safeLink);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/episodes",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const { url } = episodesQuerySchema.parse(req.query);
      const safeUrl = validateProviderInputLink(url);
      const result = await deps.executor.getEpisodes(provider, safeUrl);
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  router.get(
    "/providers/:provider/stream",
    asyncHandler(async (req, res) => {
      const { provider } = providerParamSchema.parse(req.params);
      const { link, type, download } = streamQuerySchema.parse(req.query);
      const safeLink = validateProviderInputLink(link);
      const result = await deps.executor.getStream(
        provider,
        safeLink,
        type,
        download ?? false,
      );
      res.json(formatEnvelope(result.provider, result.data, result.cached));
    }),
  );

  return router;
}
