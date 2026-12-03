# ChinnuApis Developer Documentation

**ChinnuApis** — *Powering Your Cinema. Your Universe.*  
A unified content-provider API platform exposing TypeScript provider modules sourced from `Zenda-Cross/vega-providers` through a hardened, production-ready REST API.

- **Interactive Swagger UI:** `GET /docs`
- **OpenAPI 3.0.3 Specification:** `GET /openapi.json`
- **API Base Path:** `/api/v1`

---

## Authentication & Security

When `API_AUTH_ENABLED=true`, all routes except `GET /health` require an API key supplied via either header:

- `X-API-Key: <your-api-key>`
- `Authorization: Bearer <your-api-key>`

Security controls enforced across endpoints:
- **CORS allowlist** via `CORS_ORIGINS` (plus automatic same-origin support for Swagger UI).
- **Rate limiting** (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_REQUESTS`, default `60` req / `60s`; `/health` is exempt).
- **SSRF protection** blocking loopback, private RFC1918/CGNAT IPs, IPv6 unique-local/link-local, cloud metadata endpoints (`169.254.169.254`), non-HTTP(S) schemes, private DNS resolutions, and unsafe redirect targets.
- **Secret redaction** masking cookies, authorization headers, tokens, and session credentials in logs and sanitized stream headers.

---

## General Endpoints

### `GET /`
Returns ChinnuApis service identity and navigation links.

```json
{
  "name": "ChinnuApis",
  "tagline": "Powering Your Cinema. Your Universe.",
  "description": "A unified content-provider API platform.",
  "version": "1.0.0",
  "status": "online",
  "documentation": "/docs",
  "openapi": "/openapi.json",
  "health": "/health",
  "api": "/api/v1"
}
```

### `GET /health`
Always public (bypasses API auth and rate limits). Reports service health, memory usage (`rssMb`, `heapUsedMb`, `heapTotalMb`), KV storage status (`memory` or `upstash`), provider summary counts, and cache telemetry.

### `GET /api/v1`
Returns API version `v1`, upstream attribution, and endpoint directory.

---

## Provider Discovery Endpoints

### `GET /api/v1/providers`
Lists providers loaded from `manifest.json` and `dist/`.

**Optional Query Parameters:**
- `enabled` (`true` | `false`) — filter by upstream enabled/disabled status.
- `category` (`string`) — filter by category (`global`, `india`, `english`, `anime`, `italy`).
- `includeAdult` (`true` | `false`) — pass `false` to exclude `adult: true` providers.
- `capability` (`catalog` | `genres` | `posts` | `search` | `meta` | `episodes` | `stream` | `settings`) — filter by exported module capability.

### `GET /api/v1/providers/:provider`
Returns detailed metadata, available modules, static/detected capabilities, current status, and known runtime limitations for `:provider`.

### `GET /api/v1/providers/:provider/status`
Returns runtime execution status (`untested`, `operational`, `degraded`, `unsupported`, or `disabled`), last tested timestamp, last operation, latency, and last error code/message if any.

---

## Provider Operation Endpoints

All successful operation responses return a standardized envelope:

```json
{
  "success": true,
  "service": "ChinnuApis",
  "provider": {
    "id": "internetArchive",
    "name": "Internet Archive",
    "version": "1.2"
  },
  "cached": false,
  "timestamp": "2026-12-03T00:00:00.000Z",
  "data": []
}
```

### `GET /api/v1/providers/:provider/catalog`
Calls the provider's `catalog` export (array or dynamic function). Cached in memory for 3 minutes.

### `GET /api/v1/providers/:provider/genres`
Calls the provider's `genres` export. Returns `501 UNSUPPORTED_CAPABILITY` if the provider does not export `genres`. Cached for 5 minutes.

### `GET /api/v1/providers/:provider/posts?filter=&page=1`
Calls `getPosts({ filter, page, providerValue, signal, providerContext })`. Cached for 2 minutes.

### `GET /api/v1/providers/:provider/search?q=<query>&page=1`
Calls `getSearchPosts({ searchQuery, page, providerValue, signal, providerContext })`. `q` is required and non-empty. Cached for 90 seconds.

### `GET /api/v1/providers/:provider/meta?link=<link>`
Calls `getMeta({ link, provider, providerContext })`. Cached for 10 minutes.

### `GET /api/v1/providers/:provider/episodes?url=<episodesLink>`
Calls `getEpisodes({ url, providerContext })` for providers using dynamic season links (`episodesLink`). Returns `501 UNSUPPORTED_CAPABILITY` if the provider does not export `episodes.ts`. Cached for 3 minutes.

### `GET /api/v1/providers/:provider/stream?link=<link>&type=movie&download=false`
Calls `getStream({ link, type, signal, providerContext, isDownload })`.
- **Never cached** in persistent or TTL response caches so signed URLs are freshly resolved.
- Preserves quality, protocol (`type`), subtitles, skip intervals, safe playback headers (`Referer`, `Origin`, `User-Agent`), and DRM metadata during playback (`download=false`).
- Omits DRM-protected streams when `download=true`.
- Strips sensitive credential headers (`Cookie`, `Authorization`, `X-API-Key`, etc.) from responses.

---

## Standardized Error Codes

| HTTP Status | Error Code | Meaning |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Missing or invalid query/path parameter |
| `401` | `UNAUTHORIZED` | Missing or invalid API key (`API_AUTH_ENABLED=true`) |
| `403` | `PROVIDER_DISABLED` | Provider is disabled in upstream `manifest.json` |
| `403` | `SSRF_BLOCKED` | Blocked private, loopback, metadata IP, DNS rebind, or unsafe protocol/redirect |
| `403` | `CORS_FORBIDDEN` | Request `Origin` is not in `CORS_ORIGINS` |
| `404` | `PROVIDER_NOT_FOUND` | Unknown provider ID |
| `429` | `RATE_LIMIT_EXCEEDED` | Per-IP rate limit exceeded |
| `501` | `UNSUPPORTED_CAPABILITY` | Missing provider module or interactive `openWebView` required |
| `502` | `UPSTREAM_ERROR` | Target source website failed, blocked request, or returned invalid payload |
| `503` | `SERVICE_BUSY` | Provider concurrency limit reached |
| `504` | `PROVIDER_TIMEOUT` | Provider execution exceeded `REQUEST_TIMEOUT_MS` |
