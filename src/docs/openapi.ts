export function buildOpenApiSpec(version = "1.0.0") {
  const providerPathParam = {
    name: "provider",
    in: "path",
    required: true,
    schema: { type: "string", pattern: "^[A-Za-z0-9_.-]+$" },
    description: "Provider ID from manifest.json (e.g., internetArchive, youtube, vega, mxplayer)",
  };

  const errorResponse = {
    description: "Error response",
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/ErrorResponse" },
      },
    },
  };

  return {
    openapi: "3.0.3",
    info: {
      title: "ChinnuApis Developer Documentation",
      version,
      description:
        "Powering Your Cinema. Your Universe. A unified content-provider API platform wrapping upstream Zenda-Cross/vega-providers modules with SSRF protection, KV storage, caching, and standardized REST endpoints.",
    },
    servers: [{ url: "/" }],
    tags: [
      { name: "General", description: "Service info, version, and health" },
      { name: "Providers", description: "Provider discovery and status" },
      { name: "Operations", description: "Catalog, search, metadata, episodes, and stream resolution" },
    ],
    components: {
      securitySchemes: {
        ApiKeyHeader: {
          type: "apiKey",
          in: "header",
          name: "X-API-Key",
        },
        BearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
      schemas: {
        ErrorResponse: {
          type: "object",
          properties: {
            success: { type: "boolean", example: false },
            service: { type: "string", example: "ChinnuApis" },
            error: {
              type: "object",
              properties: {
                code: { type: "string", example: "UNSUPPORTED_CAPABILITY" },
                message: { type: "string" },
                statusCode: { type: "integer", example: 501 },
                details: { type: "object", additionalProperties: true },
              },
            },
            requestId: { type: "string" },
            timestamp: { type: "string", format: "date-time" },
          },
        },
        ProviderEnvelope: {
          type: "object",
          properties: {
            success: { type: "boolean", example: true },
            service: { type: "string", example: "ChinnuApis" },
            provider: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                version: { type: "string" },
              },
            },
            cached: { type: "boolean" },
            timestamp: { type: "string", format: "date-time" },
            data: {},
          },
        },
      },
    },
    paths: {
      "/": {
        get: {
          tags: ["General"],
          summary: "Service information",
          responses: {
            200: { description: "ChinnuApis root metadata" },
          },
        },
      },
      "/health": {
        get: {
          tags: ["General"],
          summary: "Public health check",
          responses: {
            200: { description: "Runtime, memory, KV backend, and provider summary" },
          },
        },
      },
      "/api/v1": {
        get: {
          tags: ["General"],
          summary: "API v1 metadata",
          responses: {
            200: { description: "API v1 endpoint directory" },
          },
        },
      },
      "/api/v1/providers": {
        get: {
          tags: ["Providers"],
          summary: "List discovered providers",
          parameters: [
            { name: "enabled", in: "query", schema: { type: "string", enum: ["true", "false"] } },
            { name: "category", in: "query", schema: { type: "string" } },
            { name: "includeAdult", in: "query", schema: { type: "string", enum: ["true", "false"] } },
            {
              name: "capability",
              in: "query",
              schema: {
                type: "string",
                enum: ["catalog", "genres", "posts", "search", "meta", "episodes", "stream", "settings"],
              },
            },
          ],
          responses: {
            200: { description: "List of providers and capabilities" },
            400: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}": {
        get: {
          tags: ["Providers"],
          summary: "Get provider details",
          parameters: [providerPathParam],
          responses: {
            200: { description: "Provider details and known limitations" },
            404: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/status": {
        get: {
          tags: ["Providers"],
          summary: "Get provider runtime status",
          parameters: [providerPathParam],
          responses: {
            200: { description: "Provider operational status and last tested telemetry" },
            404: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/catalog": {
        get: {
          tags: ["Operations"],
          summary: "Fetch provider catalog categories",
          parameters: [providerPathParam],
          responses: {
            200: {
              description: "Catalog list",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ProviderEnvelope" } } },
            },
            501: errorResponse,
            502: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/genres": {
        get: {
          tags: ["Operations"],
          summary: "Fetch provider genres",
          parameters: [providerPathParam],
          responses: {
            200: { description: "Genres list" },
            501: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/posts": {
        get: {
          tags: ["Operations"],
          summary: "Fetch catalog posts",
          parameters: [
            providerPathParam,
            { name: "filter", in: "query", schema: { type: "string", default: "" } },
            { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          ],
          responses: {
            200: { description: "List of posts" },
            400: errorResponse,
            501: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/search": {
        get: {
          tags: ["Operations"],
          summary: "Search provider catalog",
          parameters: [
            providerPathParam,
            { name: "q", in: "query", required: true, schema: { type: "string", minLength: 1 } },
            { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          ],
          responses: {
            200: { description: "Search results" },
            400: errorResponse,
            501: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/meta": {
        get: {
          tags: ["Operations"],
          summary: "Fetch title metadata and linkList",
          parameters: [
            providerPathParam,
            { name: "link", in: "query", required: true, schema: { type: "string", minLength: 1 } },
          ],
          responses: {
            200: { description: "Title metadata" },
            400: errorResponse,
            403: errorResponse,
            501: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/episodes": {
        get: {
          tags: ["Operations"],
          summary: "Fetch dynamic episodes list for a season",
          parameters: [
            providerPathParam,
            { name: "url", in: "query", required: true, schema: { type: "string", minLength: 1 } },
          ],
          responses: {
            200: { description: "Episode list" },
            400: errorResponse,
            403: errorResponse,
            501: errorResponse,
          },
        },
      },
      "/api/v1/providers/{provider}/stream": {
        get: {
          tags: ["Operations"],
          summary: "Resolve stream sources",
          parameters: [
            providerPathParam,
            { name: "link", in: "query", required: true, schema: { type: "string", minLength: 1 } },
            { name: "type", in: "query", schema: { type: "string", default: "movie" } },
            { name: "download", in: "query", schema: { type: "string", enum: ["true", "false"], default: "false" } },
          ],
          responses: {
            200: { description: "Resolved streams (DRM omitted when download=true)" },
            400: errorResponse,
            403: errorResponse,
            501: errorResponse,
          },
        },
      },
    },
  };
}
